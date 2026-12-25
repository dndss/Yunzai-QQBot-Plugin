import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import sdk from "qq-official-bot"
import { makeMessage } from "../lib/messageBuilder.js"
import { getCurrentGroup } from "../lib/eventContext.js"
import { getRecordByMsgId, setMessageStoreRoot } from "../lib/messageStore.js"

const selfId = "10000"
const author = { id: "USER_OPENID", user_openid: "USER_OPENID", username: "小明" }
const nudge = {
  action: "戳一戳",
  from: { ...author },
  to: { id: "BOT_OPENID", user_openid: "BOT_OPENID", username: "机器人" },
}
const timestamp = "2026-12-25T18:03:48+08:00"
const events = []
const adapter = {
  config: { messageRetentionDays: 0 },
  setFriendMap () {},
  setGroupMap () {},
  getGroupInfo: async () => ({ group_name: "测试群" }),
  sendGroupMsg: (data, msg) => [data.group_id, data.user_id, data.message_id, msg],
  sendFriendMsg: (data, msg) => [data.user_id, data.message_id, msg],
  sendFriendStreamMsg: (data, payload) => [data.user_id, payload],
}
const bot = { uin: selfId, info: { appid: "app" }, adapter, pickFriend: user_id => ({ user_id }) }
global.Bot = {
  [selfId]: bot,
  makeLog () {},
  em: (name, data) => events.push([name, data, getCurrentGroup(bot)]),
}

const parser = Object.create(sdk.Bot.prototype)
parser.config = { removeAt: false }
parser.logger = { debug () {}, info () {}, error: (...args) => { throw args.at(-1) } }

async function receive (id, fields) {
  const group = Boolean(fields.group_openid)
  const type = group ? "GROUP_MESSAGE_CREATE" : "C2C_MESSAGE_CREATE"
  const packet = {
    op: 0, s: 4, t: type, id: type + ":" + id,
    d: { id, author, content: "小明戳了戳你", timestamp, ...fields },
  }
  let pending
  parser.once(group ? "message.group" : "message.private", event => {
    pending = makeMessage(adapter, selfId, event)
  })
  parser.dispatchEvent(packet.t, packet)
  await pending
  assert.equal(events.length, 1)
  return events.pop()
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), "qqbot-poke-"))
setMessageStoreRoot(root)
try {
  const mappings = new Map([
    ["map:qqbot:app:USER_OPENID", "123456"],
    ["map:qqbot:app:MEMBER_OPENID", "234567"],
    ["map:group:app:GROUP_OPENID", "345678"],
  ])
  global.redis = { get: async key => mappings.get(key) || null }
  const [name, e] = await receive("poke", { message_type: 104, nudge })
  assert.equal(name, "notice.friend.poke")
  assert.deepEqual([e.post_type, e.notice_type, e.sub_type], ["notice", "friend", "poke"])
  assert.equal(e.message, undefined)
  assert.equal(e.message_type, undefined)
  assert.equal(e.user_id, "123456")
  assert.equal(e.operator_id, e.user_id)
  assert.equal(e.target_id, selfId)
  assert.equal(e._raw_operator_id, author.id)
  assert.equal(e._raw_target_id, nudge.to.id)
  assert.equal(e.sender.nickname, author.username)
  assert.equal(e.action, nudge.action)
  assert.equal(e.time, Date.parse(timestamp) / 1000)
  assert.equal(e.event_id, "C2C_MESSAGE_CREATE:poke")
  assert.equal(e.raw.message_type, "private")
  assert.equal(e.raw.raw_message_type, 104)
  assert.deepEqual(e.raw.nudge, nudge)
  assert.deepEqual(await e.reply("你好"), [author.id, "poke", "你好"])
  assert.deepEqual(await e.streamReply({ index: 0 }), [author.id, { index: 0, msg_id: "poke" }])
  const stored = await getRecordByMsgId(bot, "poke", { userOpenId: author.id })
  assert.deepEqual(stored.raw.nudge, nudge)
  assert.equal(stored.raw.raw_message_type, 104)

  const member = {
    id: "MEMBER_OPENID", member_openid: "MEMBER_OPENID", union_openid: author.id,
    username: "小明", member_nickname: "三号同学",
  }
  const groupFields = {
    author: member, group_id: "GROUP_OPENID", group_openid: "GROUP_OPENID",
    content: "三号同学戳了戳你",
  }
  const groupNudge = {
    action: "戳一戳", from: member,
    to: { id: "GROUP_BOT", member_openid: "GROUP_BOT", bot: true, is_you: true },
  }
  const [groupName, g, context] = await receive("group-poke", {
    ...groupFields, message_type: 104, nudge: groupNudge,
  })
  assert.equal(groupName, "notice.group.poke")
  assert.deepEqual([g.post_type, g.notice_type, g.sub_type], ["notice", "group", "poke"])
  assert.equal(g.message, undefined)
  assert.equal(g.message_type, undefined)
  assert.equal(g.group_id, "345678")
  assert.equal(g.group_name, "测试群")
  assert.equal(context.openid, groupFields.group_openid)
  assert.equal(g.operator_id, "234567")
  assert.equal(g.user_id, g.operator_id)
  assert.equal(g.target_id, selfId)
  assert.equal(g._raw_target_id, groupNudge.to.id)
  assert.equal(g.sender.card, member.member_nickname)
  assert.equal(g.event_id, "GROUP_MESSAGE_CREATE:group-poke")
  assert.equal(g.raw.message_type, "group")
  assert.equal(g.raw.raw_message_type, 104)
  assert.deepEqual(g.raw.nudge, groupNudge)
  assert.deepEqual(await g.reply("你好"), [groupFields.group_openid, member.id, "group-poke", "你好"])

  const [, other] = await receive("other", {
    ...groupFields, message_type: 104, content: "三号同学戳了戳小红",
    nudge: { ...groupNudge, to: { member_openid: author.id, is_you: false } },
  })
  assert.equal(other.target_id, "123456")

  // 消息类型决定事件，nudge 只补充动作和双方信息。
  const [bareName, bare] = await receive("bare", { message_type: 104, content: "" })
  assert.equal(bareName, "notice.friend.poke")
  assert.equal(bare.operator_id, "123456")
  assert.equal(bare.target_id, selfId)
  assert.equal(bare.action, "戳一戳")
  const [bareGroupName, bareGroup] = await receive("bare-group", {
    ...groupFields, message_type: 104, content: "",
  })
  assert.equal(bareGroupName, "notice.group.poke")
  assert.equal(bareGroup.operator_id, "234567")
  assert.equal(bareGroup.target_id, selfId)
  const [partialName, partial] = await receive("partial", {
    ...groupFields, message_type: "104", nudge: { to: { member_openid: "OTHER" } },
  })
  assert.equal(partialName, "notice.group.poke")
  assert.equal(partial.target_id, "OTHER")
  const [, fromOnly] = await receive("from-only", { message_type: 104, author: {}, nudge })
  assert.equal(fromOnly.operator_id, "123456")
  assert.deepEqual(await fromOnly.reply("你好"), [author.id, "from-only", "你好"])
  const [notPoke, normal] = await receive("plain", { message_type: 0, nudge })
  assert.equal(notPoke, "message.private.friend")
  assert.equal(normal.raw.raw_message_type, 0)
  const [notGroupPoke] = await receive("plain-group", {
    ...groupFields, message_type: 0, nudge: groupNudge,
  })
  assert.equal(notGroupPoke, "message.group.normal")

  delete global.redis
  const [, unmapped] = await receive("group-unbound", {
    ...groupFields, message_type: 104, nudge: groupNudge,
  })
  assert.equal(unmapped.group_id, groupFields.group_openid)
  assert.equal(unmapped.operator_id, member.id)
  assert.equal(unmapped.target_id, selfId)
  const [normalGroup] = await receive("group-text", { ...groupFields, message_type: 0 })
  assert.equal(normalGroup, "message.group.normal")
  const [, unbound] = await receive("unbound", { message_type: 104, nudge })
  assert.equal(unbound.operator_id, author.id)
  assert.equal(unbound.target_id, selfId)

  const [textName, text] = await receive("text", { message_type: 0 })
  assert.equal(textName, "message.private.friend")
  assert.deepEqual(text.message, [{ type: "text", text: "小明戳了戳你" }])
} finally {
  await fs.rm(root, { recursive: true, force: true })
}
