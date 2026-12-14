import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { after, beforeEach, mock, test } from "node:test"
import { setImmediate as nextTurn } from "node:timers/promises"
import { Bot as SdkBot, ReceiverFactory } from "qq-official-bot"
import * as store from "../lib/messageStore.js"

// 使用插件实际加载的 SDK。隔离登录、HTTP、持久化和无关的应用入口。
mock.method(SdkBot.prototype, "start", async () => {})
mock.method(SdkBot.prototype, "getSelfInfo", async () => ({ username: "bot" }))
function stub (path, exports) {
  mock.module(new URL(path, import.meta.url).href, { exports })
}
stub("../lib/config.js", { config: { token: [], bot: { logLevel: "off" } } })
stub("../lib/converter.js", { Converter: class {} })
stub("../lib/messageSender.js", { installMessageSender () {} })
stub("../lib/messageStore.js", { ...store, saveMsgRecord: async () => {} })
stub("../app/bind.js", {})
stub("../app/groupBind.js", {})
stub("../app/qrlogin.js", { QRLoginPlugin: class {} })

const logs = []
const calls = []
const mappings = new Map([
  ["map:group:app:A", "100001"], ["map:group:app:B", "100002"],
  ["map:qqbot:app:member", "200001"], ["map:qqbot:app:inviter", "200002"],
])
global.redis = { get: async key => mappings.get(key) }
global.logger = { info () {}, yellow: value => value, green: value => value }
global.Bot = Object.assign(new EventEmitter(), {
  adapter: [],
  getMap: () => new Map(),
  makeLog: (...args) => logs.push(args),
  em (name, event) {
    if (event.group_id) event.group = event.bot.pickGroup(event.group_id)
    this.emit(name, event)
    if (name === "request.group.add") this.emit("request", event)
  },
})
await import("../index.js")
const adapter = Bot.adapter[0]
await adapter.connect("one:app:token:secret:1")
await adapter.connect("two:app2:token:secret:1")
const bot = Bot.one
let respond
for (const client of [bot, Bot.two]) {
  client.sdk.request.defaults.adapter = async config => {
    const call = {
      method: config.method, url: config.url,
      data: config.data ? JSON.parse(config.data) : config.params,
    }
    calls.push(call)
    return { status: 200, data: await respond(call) }
  }
}
after(async () => {
  for (const client of [bot, Bot.two]) {
    await client.logout()
    client.sdk.sessionManager.connectionManager.destroy()
  }
  ReceiverFactory.clearAll()
})
const item = {
  member_openid: "member", join_request_id: "flag", username: "申请人",
  apply_at: "2026-08-05T16:21:40+08:00", risk_tips: "提示",
  verify_info: { method: "verify_message", verify_message: "验证内容" },
}
beforeEach(() => {
  calls.length = 0
  logs.length = 0
  respond = call => call.method === "get" ? { list: [item], next_cursor: "" } : {}
  for (const id of ["100001", "100002"])
    bot.gl.set(id, { group_name: "群" + id, member_role: "admin" })
})

// 在 Yunzai 监听函数内部执行插件逻辑，让每个异步处理流程保留自己的来源群。
function listen (name, run, match = () => true) {
  return new Promise((resolve, reject) => {
    function handler (event) {
      if (!match(event)) return
      Bot.off(name, handler)
      Promise.resolve().then(() => run(event)).then(resolve, reject)
    }
    Bot.on(name, handler)
  })
}

function message (type, group, run) {
  const sub = type === "private" ? "friend" : "normal"
  const result = listen(`message.${type === "guild" ? "group" : type}.${sub}`, run,
    event => event.raw.group_openid === group)
  bot.sdk.emit("message." + type, {
    post_type: "message", message_type: type, sub_type: sub, group_openid: group,
    id: "message", sender: { user_id: "sender" }, message: [], raw_message: "",
    guild_id: "guild", channel_id: "channel",
  })
  return result
}

test("私聊、频道和无上下文返回空数组，显式指定群也不能绕过", async () => {
  const check = async () => {
    assert.deepEqual(await bot.getSystemMsg(), [])
    assert.deepEqual(await bot.pickGroup("100001").getJoinRequests(), [])
    assert.equal(await bot.setGroupAddRequest("flag", true), false)
  }
  await check()
  await message("group", "A", async () => {
    await message("private", undefined, check)
    await message("guild", undefined, check)
  })
  await check()
  assert.equal(calls.length, 0)
})

test("并发触发的命令只查询自己的群，群对象和账号不能串用", async () => {
  const both = Promise.withResolvers()
  let count = 0
  await Promise.all(["A", "B"].map(group => message("group", group, async e => {
    if (++count === 2) both.resolve()
    await both.promise
    await nextTurn()
    assert.equal(e.group.id, e.group_id)
    assert.deepEqual(await Bot.two.getSystemMsg(), [])
    assert.deepEqual(await bot.pickGroup("100003").getSystemMsg(), [])
    const [request] = await e.bot.getSystemMsg()
    assert.equal(request.group_id, e.group_id)
    assert.equal(request._raw_group_id, group)
    assert.equal((await e.group.getJoinRequests())[0].group_id, e.group_id)
    assert.equal((await e.group.getSystemMsg())[0].group_id, e.group_id)
  })))
  assert.equal(calls.length, 6)
  assert.deepEqual(await bot.getSystemMsg(), [])
})

test("官方群消息、成员通知和按钮沿用触发群，不从按钮缓存猜测群号", async () => {
  const check = async e => {
    const [request] = await e.bot.getSystemMsg()
    assert.equal(request.group_id, "100001")
    assert.equal(request._raw_group_id, "A")
  }
  const command = listen("message.group.normal", check)
  bot.sdk.dispatchEvent("GROUP_AT_MESSAGE_CREATE", { d: {
    id: "msg", group_openid: "A", author: { id: "sender" }, content: "#查看加群申请",
  } })
  await command
  const notice = listen("notice.group.increase", check)
  bot.sdk.emit("notice", { sub_type: "member.increase", group_id: "A", user_id: "user" })
  await notice
  bot.callback.button = { group_id: "B", message_id: [], message: "#查看加群申请" }
  for (const group_id of ["A", undefined]) {
    const callback = listen("message.group.callback", group_id ? check :
      async e => assert.deepEqual(await e.bot.getSystemMsg(), []))
    bot.sdk.emit("notice", {
      sub_type: "action", notice_type: "group", group_id, operator_id: "user",
      data: { resolved: { button_id: "button" } }, async reply () {},
    })
    await callback
  }
  assert.deepEqual(calls.map(c => c.url), Array(3).fill("/v2/groups/A/join_request_list"))
})

test("分页按申请 ID 去重，支持椰奶的筛选、查看和逐个审批", async () => {
  const next = { ...item, join_request_id: "second", member_openid: "other", invited_by: "inviter",
    verify_info: { method: "admin_review_qa", review_qa_list: [{ question: "问题", answer: "答案" }] } }
  respond = ({ method, data }) => method === "post" ? {} : data.cursor
    ? { list: [item, next], next_cursor: "" }
    : { list: [item], next_cursor: "abc+/=" }
  await message("group", "A", async e => {
    const list = (await e.bot.getSystemMsg()).filter(i =>
      i.request_type === "group" && i.sub_type === "add" && i.group_id === e.group_id)
    assert.equal(list.length, 2)
    assert.deepEqual(calls.map(c => c.data), [{ limit: 50 }, { limit: 50, cursor: "abc+/=" }])
    const [first, second] = list
    assert.equal(first.user_id, "200001")
    assert.equal(first.group_name, "群100001")
    assert.equal(first.comment, "验证内容")
    assert.equal(first.tips, "提示")
    assert.equal(first.nickname, "申请人")
    assert.equal(first.time, Date.parse(item.apply_at) / 1000)
    assert.equal(second.user_id, "other")
    assert.equal(second.inviter_id, "200002")
    assert.equal(second.comment, "问：问题\n答：答案")
    assert.deepEqual(await Promise.all([first.approve(true), first.approve(false)]), [true, false])
    assert.equal(await second.approve(false), true)
    assert.deepEqual(calls.slice(2), [
      { method: "post", url: "/v2/groups/A/approval_join_request/member", data: { op: "approve", join_request_id: "flag" } },
      { method: "post", url: "/v2/groups/A/approval_join_request/other", data: { op: "decline", join_request_id: "second" } },
    ])
  })
})

test("按 flag 处理只匹配当前列表，拒绝时可指定理由和拉黑选项", async () => {
  await message("group", "B", async e => {
    assert.equal(await e.bot.setGroupAddRequest("missing", true), false)
    assert.equal(await e.bot.setGroupAddRequest("flag", false, "理由", true), true)
    assert.deepEqual(calls.map(c => c.method), ["get", "get", "post"])
    assert.equal(calls.at(-1).url, "/v2/groups/B/approval_join_request/member")
    assert.deepEqual(calls.at(-1).data, {
      op: "decline", join_request_id: "flag", reject_reason: "理由", add_to_member_blacklist: true,
    })
  })
})

test("网关只派发一次待处理申请，读取不可枚举的验证信息，不自动提交", async () => {
  bot.sdk.receiver.session = bot.sdk.sessionManager
  const dispatch = extra => bot.sdk.receiver.handleMessage(JSON.stringify({
    op: 0, t: "GROUP_JOIN_REQUEST", id: "event", d: { ...item, group_openid: "A", ...extra },
  }))
  const events = []
  Bot.on("request", e => events.push(e))
  const pending = listen("request.group.add", async e => {
    assert.equal(e.self_id, "one")
    assert.equal(e.flag, "flag")
    assert.equal(e.comment, "验证内容")
    assert.equal(e.group_id, "100001")
    assert.equal(e.user_id, "200001")
    assert.equal(calls.length, 0)
    assert.equal((await e.bot.getSystemMsg())[0].group_id, "100001")
    assert.equal(await e.approve(false), true)
    assert.equal(calls.at(-1).data.join_request_id, "flag")
  })
  await dispatch({})
  await pending
  await dispatch({ auto_approved: { strategy_id: "handled" } })
  await nextTurn()
  assert.equal(events.length, 1)
  assert.equal(calls.length, 2)
  assert.doesNotMatch(JSON.stringify(logs), /验证内容/)
})

test("查询异常保留错误，重复游标停止，审批失败返回 false", async () => {
  await message("group", "A", async e => {
    const [request] = await e.bot.getSystemMsg()
    respond = () => ({ list: [], next_cursor: "repeat" })
    await assert.rejects(e.bot.getSystemMsg(), /游标重复/)
    respond = () => ({})
    await assert.rejects(e.bot.getSystemMsg(), /格式异常/)
    respond = () => { throw Object.assign(new Error("denied"), { code: 40103011 }) }
    await assert.rejects(e.bot.getSystemMsg(), /denied/)
    assert.equal(await request.approve(true), false)
    assert.equal(calls.filter(c => c.method === "post").length, 1)
  })
})
