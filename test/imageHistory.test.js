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

test("SDK live key is applied to different files without changing stored messages", async () => {
  const group = "rotation"
  const scope = { groupOpenId: group }
  const sdk = new SdkBot({ appid: "sdk-test", mode: "websocket", intents: [] })
  sdk.logger = { debug () {}, info () {}, warn () {} }
  const active = { ...makeBot("90210"), sdk }
  await save(group, "target", 100, [image(old)], {}, active)
  const src = url(99, "live", { digest: 9 })
  sdk.processPayload("event", "message.group", {
    id: "current", group_id: group, author: { id: "sender" }, content: "",
    timestamp: "2026-01-01T00:00:00+08:00", attachments: [{ content_type: "image/jpeg", url: src }],
  })
  await save(group, "current", 200, [image(src)], {}, active)
  const expected = url(1, "live")
  assert.equal(await resolveImageUrl(active, old, scope), expected)
  assert.equal(await resolveImageUrl(active, old, { groupOpenId: "other" }), expected)
  assert.equal(await resolveImageUrl(active, old, { userOpenId: "other" }), old)
  await save("other", "another", 300, [image(old)], {}, active)
  assert.equal((await getRecordByMsgId(active, "another")).message[0].url, expected)
  const result = await getRecordByMsgId(active, "target", scope)
  assert.equal(result.message[0].url, expected)
  assert.equal(result.message[0].file, expected)
  assert.equal(result.raw.message[0].url, old)
  assert.equal(await markMsgRecordRecalled(active, "current", scope), true)
  assert.equal(await resolveImageUrl(active, old, { groupOpenId: "other" }), old)
  assert.equal(await resolveImageUrl(active, old, scope), old)
})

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

test("a quoted attachment wins over historical URLs without changing the original message", async () => {
  const group = "quoted-images"
  const scope = { groupOpenId: group }
  const secondOld = url(3, "old2", { digest: 4 })
  const secondFresh = url(4, "fresh2", { digest: 4 })
  const fresh = url(1, "fresh")
  const unrelated = url(5, "other", { digest: 5 })
  const original = [
    { type: "text", text: "标题" }, { ...image(old), name: "a.jpg" }, image(secondOld), image(unrelated),
  ]
  await save(group, "images", 100, original)
  await save(group, "previous", 200, [image(replacement)])
  const attachment = url => ({ content_type: "image/jpeg", url })
  await makeMessage(adapter, bot.uin, {
    id: "quote-many", post_type: "message", message_type: "group", sub_type: "normal",
    group_id: group, sender: { user_id: "sender" }, message: [], timestamp: 300,
    message_scene: { ext: ["ref_msg_idx=idx-images"] },
    msg_elements: [
      { msg_idx: "other", attachments: [attachment(url(5, "wrong", { digest: 5 }))] },
      { msg_idx: "idx-images", attachments: [
        attachment(secondFresh), attachment(copy), attachment(fresh),
        attachment(url(5, "wrongSpec", { spec: 1, digest: 5 })),
        attachment(url(5, "wrongApp", { app: 1406, digest: 5 })),
        attachment(url(5, "wrongSize", { size: 45, digest: 5 })),
      ] },
    ],
  })
  const live = emitted
  assert.equal(live.source.seq, "images")
  const reply = await live.getReply()
  assert.equal(reply.message_id, "images")
  assert.equal(reply.time, 100)
  assert.equal(reply.message[0].text, "标题")
  assert.equal(reply.message[1].name, "a.jpg")
  assert.deepEqual(reply.message.slice(1).map(i => i.url), [fresh, secondFresh, unrelated])
  assert.deepEqual(reply.message.slice(1).map(i => i.file), [fresh, secondFresh, unrelated])
  assert.deepEqual(reply.message[2].imageInfo, parseImageUrl(secondFresh))
  assert.equal(reply.raw.message[1].url, old)
  assert.equal((await getRecordByMsgId(bot, "images", scope)).message[1].url, replacement)
  assert.equal(await resolveImageUrl(bot, old, scope), replacement)
  await markMsgRecordRecalled(bot, "images", scope)
  assert.equal(await live.getReply(), null)
})

test("reply lookup keeps historical fallback for images without matching attachments", async () => {
  const group = "no-matching-image"
  await save(group, "original", 100, [image(old)])
  await save(group, "repost", 200, [image(replacement)])
  await makeMessage(adapter, bot.uin, {
    id: "quote-wrong", post_type: "message", message_type: "group", sub_type: "normal",
    group_id: group, sender: { user_id: "sender" }, message: [], timestamp: 300,
    message_scene: { ext: ["ref_msg_idx=idx-original"] },
    msg_elements: [{ msg_idx: "unrelated", attachments: [{ content_type: "image/jpeg", url: copy }] }],
  })
  assert.equal((await emitted.getReply()).message[0].url, replacement)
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
  assert.equal(reply.message[0].url, old)
  assert.equal(reply.message[0].file, old)
  assert.deepEqual(reply.message[0].imageInfo, parseImageUrl(old))
  assert.equal((await resolveMessageImages(bot, [image(old)], scope, 300))[0].url, old)
})
