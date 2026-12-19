import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { Bot as SdkBot, parseImageUrl } from "qq-official-bot"

import { makeMessage } from "../lib/messageBuilder.js"
import {
  getRecordByMsgId, getRecordByMsgIdx, markMsgRecordRecalled, resolveImageUrl,
  resolveMessageImages, saveMsgRecord, setMessageStoreRoot,
} from "../lib/messageStore.js"

const root = await fs.mkdtemp(path.join(os.tmpdir(), "qqbot-image-history-"))
setMessageStoreRoot(root)
const adapter = {
  getGroupInfo: async () => ({ group_name: "图片测试" }),
  setGroupMap: async () => {},
}
function makeBot (id) {
  return {
    uin: id, info: { appid: "app-" + id }, adapter,
    pickGroup: () => ({ pickMember: () => ({}) }),
    pickFriend: () => ({}),
  }
}
let emitted
const bot = makeBot("12345")
const second = makeBot("54321")
const previousBot = global.Bot
global.Bot = {
  [bot.uin]: bot, [second.uin]: second, makeLog () {},
  em: (_name, data) => { emitted = data },
}
after(async () => {
  global.Bot = previousBot
  await fs.rm(root, { recursive: true, force: true })
})

function url (id, key, { app = 1407, size = 42, spec = 0, digest = 3 } = {}) {
  const fileId = Buffer.from([
    8, id, 18, 20, ...Buffer.alloc(20, digest), 24, size, 32, app === 1407 ? 255 : 254, 10,
  ]).toString("base64url")
  return `https://multimedia.nt.qq.com.cn/download?appid=${app}&fileid=${fileId}&spec=${spec}&rkey=${key}`
}
const image = url => ({ type: "image", url, file: url })
async function save (group, id, time, message, extra = {}, account = bot) {
  assert.equal(await saveMsgRecord(account, {
    scene: "group", group_openid: group, message_id: id, msg_idx: "idx-" + id,
    time, message, ...extra,
  }), true)
}
const old = url(1, "old")
const replacement = url(1, "second")
const copy = url(2, "new")

test("SDK ordinary and forwarded attachments retain metadata and file aliases", async () => {
  const parser = Object.create(SdkBot.prototype)
  parser.removeAt = () => {}
  parser.logger = { debug () {}, info () {}, warn () {} }
  parser.self_id = bot.uin
  for (const forward of [false, true]) {
    const event = parser.processPayload("event", "message.group", {
      id: "live-" + forward, group_id: "live", author: { id: "sender" },
      timestamp: "2026-01-01T00:00:00+08:00",
      ...(forward
        ? {
          message_type: 102,
          content: `[转发]\n=== 消息 1 ===\n[发送者] A\n[附件1] 类型:图片 文件名:a.jpg 尺寸:10x20 URL:${old}`,
        }
        : { content: "", attachments: [{ content_type: "image/jpeg", url: old }] }),
    })
    await makeMessage(adapter, bot.uin, event)
    const first = emitted.message[0]
    const segment = forward ? first.data[0].message[0] : first
    assert.equal(segment.file, old)
    assert.equal(segment.url, old)
    assert.deepEqual(segment.imageInfo, parseImageUrl(old))
    assert.equal(segment.imageInfo.mediaAppId, 1407)
    assert.equal(segment.imageInfo.size, 42)
    assert.equal("rkey" in segment.imageInfo, false)
  }
})

test("newer whole links are scoped, prefer the same file, drop recalled sources and preserve JSONL", async () => {
  const scope = { groupOpenId: "group" }
  await save("group", "source", 100, [image(old)])
  assert.equal(await resolveImageUrl(bot, old, scope), old)
  await save("group", "same-file", 200, [image(replacement)])
  await save("group", "same-content", 300, [image(copy)])
  await save("group", "question", 400, [], { ref_msg_idx: "idx-source" })
  const dir = path.join(root, bot.uin, "messages", "groups", "group")
  const file = path.join(dir, (await fs.readdir(dir))[0])
  const before = await fs.readFile(file, "utf8")
  const [byId, byIdx, quoted] = await Promise.all([
    getRecordByMsgId(bot, "source"), getRecordByMsgIdx(bot, "idx-source", scope),
    getRecordByMsgId(bot, "question", scope),
  ])
  for (const record of [byId, byIdx, await quoted.getReply()]) {
    assert.equal(record.message[0].url, replacement)
    assert.equal(record.message[0].file, replacement)
    assert.equal(record.raw.message[0].url, old)
  }
  assert.equal(await fs.readFile(file, "utf8"), before)
  assert.equal(await markMsgRecordRecalled(bot, "same-file", scope), true)
  const restored = await getRecordByMsgId(bot, "source", scope)
  assert.equal(restored.message[0].url, copy)
  assert.deepEqual(restored.message[0].imageInfo, parseImageUrl(copy))
  assert.equal((await quoted.getReply()).message[0].url, copy)
  assert.equal(await markMsgRecordRecalled(bot, "same-content", scope), true)
  assert.equal(await resolveImageUrl(bot, old, scope), old)
  assert.equal(await markMsgRecordRecalled(bot, "source", scope), true)
  assert.equal(await quoted.getReply(), null)
  await makeMessage(adapter, bot.uin, {
    id: "quoted-recalled", post_type: "message", message_type: "group", sub_type: "normal",
    group_id: "group", sender: { user_id: "sender" }, message: [], timestamp: 500,
    message_scene: { ext: ["ref_msg_idx=idx-source"] },
    msg_elements: [{ msg_idx: "idx-source", attachments: [{ content_type: "image/jpeg", url: old }] }],
  })
  assert.equal(emitted.getReply, undefined)
})

test("account, OpenID, scene, mediaAppId, size, digest and spec boundaries", async () => {
  const scope = { groupOpenId: "isolation" }
  await save("another", "other-group", 200, [image(copy)])
  await save("isolation", "other-bot", 210, [image(replacement)], {}, second)
  await save("isolation", "other-friend", 220, [image(copy)], { scene: "private", user_openid: "isolation" })
  await save("isolation", "out", 230, [image(copy)], { direction: "outgoing" })
  await save("isolation", "other-fields", 240, [
    image(url(1, "spec", { spec: 1 })), image(url(2, "app", { app: 1406 })),
    image(url(3, "size", { size: 43 })), image(url(4, "sha1", { digest: 2 })),
  ])
  await save("isolation", "inline", 250, [image(copy)], { raw: { content: '<image,url="...">' } })
  await save("isolation", "malformed-info", 260, [{ ...image(copy), imageInfo: "fake" }])
  await makeMessage(adapter, bot.uin, {
    id: "inline-attr", post_type: "message", message_type: "group", sub_type: "normal",
    group_id: "isolation", sender: { user_id: "sender" }, timestamp: 270,
    content: `<image,url="${copy}",imageInfo="fake">`,
    message: [{ type: "image", data: { url: copy, imageinfo: "fake" } }],
  })
  assert.equal(emitted.message[0].imageSource, "inline")
  assert.equal("imageinfo" in emitted.message[0], false)
  assert.equal(await resolveImageUrl(second, old, scope), replacement)
  assert.equal(await resolveImageUrl(bot, old, { userOpenId: "isolation" }), copy)
  assert.equal(await resolveImageUrl(bot, old, scope), old)
  assert.equal(await resolveImageUrl(bot, old), old)
  assert.equal(await resolveImageUrl(bot, old, { ...scope, userOpenId: "isolation" }), old)
  assert.equal(await resolveImageUrl(bot, "https://example.org/test", scope), "https://example.org/test")
})

test("nested forward attachments and quote previews can look up replacements without providing them", async () => {
  const scope = { groupOpenId: "nested" }
  const node = item => ({ type: "node", data: [{ message: [item] }] })
  await save("nested", "forward", 100, [node(node(image(old)))])
  await save("nested", "other-forward", 150, [node(image(replacement))])
  assert.equal(await resolveImageUrl(bot, old, scope), old)
  await save("nested", "new", 200, [image(copy)])
  const forward = await getRecordByMsgId(bot, "forward", scope)
  assert.equal(forward.message[0].data[0].message[0].data[0].message[0].file, copy)
  await makeMessage(adapter, bot.uin, {
    id: "question-2", post_type: "message", message_type: "group", sub_type: "normal",
    group_id: "nested", sender: { user_id: "sender" }, message: [], timestamp: 201,
    message_scene: { ext: ["ref_msg_idx=missing"] },
    msg_elements: [{ msg_idx: "missing", attachments: [{ content_type: "image/jpeg", url: old }] }],
  })
  const reply = await emitted.getReply()
  assert.equal(reply.message[0].url, copy)
  assert.deepEqual(reply.message[0].imageInfo, parseImageUrl(copy))
  assert.equal((await resolveMessageImages(bot, [image(old)], scope, 300))[0].url, old)
})
