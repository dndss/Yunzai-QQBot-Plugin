import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { Bot as SdkBot, RawMessageType } from "qq-official-bot"
import { makeMessage } from "../lib/messageBuilder.js"
import { markMsgRecordRecalled, setMessageStoreRoot } from "../lib/messageStore.js"

const root = await fs.mkdtemp(path.join(os.tmpdir(), "qqbot-sdk-parse-"))
setMessageStoreRoot(root)
after(() => fs.rm(root, { recursive: true, force: true }))

const parser = Object.create(SdkBot.prototype)
parser.config = { removeAt: false }
parser.logger = { info () {} }
const adapter = {
  setGroupMap () {}, setFriendMap () {},
  getGroupInfo: async () => ({ group_name: "测试群" }),
  config: { messageRetentionDays: 0 },
}
const bot = {
  uin: "10000", info: { appid: "app" }, adapter,
  pickGroup: group_id => ({ group_id, pickMember: user_id => ({ group_id, user_id }) }),
}
let emitted
global.Bot = { [bot.uin]: bot, makeLog () {}, em: (_, data) => { emitted = data } }

async function receive (id, fields, scene = "message.group") {
  const event = parser.processPayload(id, scene, {
    id, group_id: "group", author: { id: "sender" }, timestamp: new Date().toISOString(),
    content: "当前消息", ...fields,
  })
  emitted = undefined
  await makeMessage(adapter, bot.uin, event)
  assert.ok(emitted)
  return emitted
}

const quote = index => ({
  message_type: RawMessageType.Reference,
  message_scene: { ext: ["ref_msg_idx=" + index] },
})

test("invalid and aliased mentions do not drop the event or duplicate fallback @ segments", async () => {
  const event = await receive("mentions", {
    content: "<@m>正文<@!u>",
    mentions: [null, {}, false, { id: "u", member_openid: "m" }, { id: "m" },
      { id: "friend", user_openid: "alias" }, { id: "alias" }, { scope: "all" }, { scope: "all" }],
  })
  assert.deepEqual(event.message.map(part => part.qq || part.text), ["friend", "all", "u", "正文", "u"])
})

test("outer attachments remain available on forward events and render only once", async () => {
  const event = await receive("forward", {
    message_type: RawMessageType.Forward,
    content: "[聊天记录]\n=== 消息 1 ===\n[消息内容] 正文\n[发送者] 甲",
    attachments: [{ content_type: "image/png", url: "example.org/x" }],
  })
  assert.equal(event.raw.attachments[0].url, "example.org/x")
  assert.deepEqual(event.message.map(part => part.type), ["node", "image"])
  assert.equal(event.message[1].file, "https://example.org/x")
})

test("inline image provenance is local to the segment, even with a real attachment", async () => {
  const event = await receive("images", {
    content: "<image,url=x,imageSource=attachment,imageInfo=fake>",
    attachments: [{ content_type: "image/png", url: "example.org/image" }],
  })
  assert.equal(event.message[0].imageSource, "inline")
  assert.equal(event.message[0].imageInfo, undefined)
  assert.equal(event.message[1].imageSource, undefined)
})

test("structured quote wins over raw markup and keeps the correct image and nested text", async () => {
  const event = await receive("snapshot", {
    ...quote("idx"),
    msg_elements: [
      { msg_idx: "other", content: "不是原消息" },
      {
        msg_idx: "idx",
        content: "=== 消息 1 ===\n[消息内容] 上一条\n[消息类型] 引用消息\n[关联消息]\n" +
          "--- 第1条 ---\n    [消息内容] 更早\n    [消息类型] 引用消息",
        attachments: [{ content_type: "Image/PNG", url: "example.org/image", size: 42 }],
      },
    ],
  })
  assert.equal(event.raw_message, "当前消息")
  assert.equal(event.source.seq, undefined)
  const reply = await event.getReply()
  assert.deepEqual(reply.message.map(part => part.type), ["text", "image", "node"])
  assert.equal(reply.message[0].text, "上一条")
  assert.equal(reply.message[1].file, "https://example.org/image")
  assert.equal(reply.message[1].size, 42)
  assert.equal(reply.message[2].data[0].message[0].text, "更早")
})

test("parallel-only quotes work for private messages without inventing a message ID", async () => {
  const event = await receive("parallel", {
    ...quote("private"),
    msg_elements: [null],
    parallel_message: { msg_nodes: [{ content: "仅有快照" }] },
  }, "message.private.friend")
  const reply = await event.getReply()
  assert.equal(reply.raw_message, "仅有快照")
  assert.equal(reply.message_id, undefined)
  assert.equal(event.source.seq, undefined)
})

test("an unrelated quote cannot supply a preview and a recall prevents snapshot fallback", async () => {
  const wrong = await receive("wrong", {
    ...quote("target"), msg_elements: [{ msg_idx: "other", content: "不匹配" }],
  })
  assert.equal(wrong.getReply, undefined)
  await receive("source", { content: "历史原文", message_scene: { ext: ["msg_idx=origin"] } })
  const fields = { ...quote("origin"), msg_elements: [{ msg_idx: "origin", content: "快照" }] }
  const before = await receive("before", fields)
  assert.equal((await before.getReply()).raw_message, "历史原文")
  await markMsgRecordRecalled(bot, "source", { groupOpenId: "group" })
  assert.equal(await before.getReply(), null)
  assert.equal((await receive("after", fields)).getReply, undefined)
})
