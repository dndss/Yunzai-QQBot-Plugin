import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import sdk from "qq-official-bot"

const redisStore = new Map()
global.redis = {
  get: async key => redisStore.get(key) || null,
  set: async (key, value) => redisStore.set(key, value),
  del: async keys => {
    for (const key of Array.isArray(keys) ? keys : [keys]) redisStore.delete(key)
  },
}

const calls = []
let emitted
const adapter = {
  config: { messageRetentionDays: 0 },
  sendGroupMsg: async (data, message) => calls.push(["reply", data, message]),
  recallGroupMsg: async (data, messageId) => calls.push(["recall", data, messageId]),
  sendFriendMsg: async (data, message) => calls.push(["friend-reply", data, message]),
  recallFriendMsg: async (data, messageId) => calls.push(["friend-recall", data, messageId]),
  getGroupInfo: async data => ({ group_id: data.group_id, group_name: "测试群" }),
  setGroupMap: async () => {},
  setFriendMap: async () => {},
}
const bot = {
  uin: "10000",
  nickname: "QQBot",
  info: { id: "10000", appid: "appid" },
  adapter,
  pickGroup: groupId => ({
    group_id: groupId,
    pickMember: userId => ({ group_id: groupId, user_id: userId }),
  }),
  pickFriend: userId => ({ user_id: userId }),
}
global.Bot = {
  10000: bot,
  em: (_name, data) => { emitted = data },
  makeLog: () => {},
}

const {
  MESSAGE_RECORD_VERSION,
  adaptMessageRecord,
  sanitizeRawMessage,
} = await import("../lib/messageRecord.js")
const {
  getRecordByMsgId,
  getRecordByMsgIdx,
  isReferenceMessageIndex,
  markMsgRecordRecalled,
  parseElementMessage,
  saveMsgRecord,
  setMessageStoreRoot,
} = await import("../lib/messageStore.js")
const { makeMessage } = await import("../lib/messageBuilder.js")
const { installMessageSender } = await import("../lib/messageSender.js")

const messageStoreRoot = await fs.mkdtemp(path.join(os.tmpdir(), "qqbot-message-store-"))
setMessageStoreRoot(messageStoreRoot)

const raw = {
  posttype: "message",
  messagetype: "group",
  subtype: "normal",
  messageid: "message-1",
  userid: "USER_OPENID",
  groupid: "GROUP_OPENID",
  timestamp: 123,
  author: { username: "测试用户", member_nickname: "旧记录群昵称", memberrole: "admin", id: "USER_OPENID" },
  sender: { userid: "USER_OPENID", permissions: ["normal"] },
  message: [{ type: "text", data: { text: "hello" } }],
  rawmessage: "hello",
  auth_token: "top-secret",
  binary: Buffer.from([0, 1, 255]),
  nested: {
    authToken: "nested-secret",
    keep: "kept",
    view: new Uint8Array([1, 2, 3, 4]),
  },
  messagescene: { ext: ["msgidx=idx-1", "authtoken=secret", "auth_token=secret-2"] },
}
const sanitized = sanitizeRawMessage(raw)
assert.deepEqual(sanitized.messagescene.ext, ["msgidx=idx-1"])
assert.equal("auth_token" in sanitized, false)
assert.equal("authToken" in sanitized.nested, false)
assert.equal(sanitized.nested.keep, "kept")
assert.deepEqual(sanitized.binary, { type: "Buffer", byteLength: 3 })
assert.deepEqual(sanitized.nested.view, { type: "Uint8Array", byteLength: 4 })
assert.deepEqual(
  sanitizeRawMessage({ file: { type: "Buffer", data: [0, 1, 2] } }),
  { file: { type: "Buffer", byteLength: 3 } },
)

const incoming = await adaptMessageRecord(adapter, bot, {
  version: MESSAGE_RECORD_VERSION,
  direction: "incoming",
  scene: "group",
  self_id: "10000",
  msg_idx: "idx-1",
  message_id: "message-1",
  raw: sanitized,
})
assert.equal(incoming.user_id, "USER_OPENID")
assert.equal(incoming.group_id, "GROUP_OPENID")
assert.equal(incoming.sender.nickname, "测试用户")
assert.equal(incoming.sender.card, "旧记录群昵称")
assert.equal(incoming.sender.role, "admin")
assert.deepEqual(incoming.message, [{ type: "text", text: "hello" }])
assert.equal(incoming.group.group_id, "GROUP_OPENID")
assert.equal(incoming.member.user_id, "USER_OPENID")
assert.equal(incoming.raw.messageid, "message-1")
assert.equal(Object.keys(incoming).includes("raw"), false)
assert.equal(Object.keys(incoming).includes("bot"), false)
assert.equal(Object.keys(incoming).includes("group"), false)
assert.equal(Object.keys(incoming).includes("member"), false)
assert.equal(JSON.stringify(incoming).includes("secret"), false)
await incoming.reply("reply")
await incoming.recall()
assert.equal(calls[0][0], "reply")
assert.equal(calls[0][1].bot, bot)
assert.equal(calls[1][0], "recall")
assert.equal(calls[1][1].bot, bot)

const privateIncoming = await adaptMessageRecord(adapter, bot, {
  version: MESSAGE_RECORD_VERSION,
  direction: "incoming",
  scene: "private",
  self_id: "10000",
  msg_idx: "private-idx",
  message_id: "private-message",
  raw: {
    messagetype: "private",
    subtype: "friend",
    messageid: "private-message",
    userid: "FRIEND_OPENID",
    message: [{ type: "text", data: { text: "private" } }],
    rawmessage: "private",
  },
})
await privateIncoming.reply("private-reply")
await privateIncoming.recall()
assert.equal(calls[2][0], "friend-reply")
assert.equal(calls[2][1].bot, bot)
assert.equal(calls[3][0], "friend-recall")
assert.equal(calls[3][1].bot, bot)

await saveMsgRecord(bot, {
  direction: "incoming",
  scene: "group",
  self_id: "10000",
  time: 123,
  msg_idx: "idx-1",
  message_id: "message-1",
  group_openid: "GROUP_OPENID",
  sender: { user_openid: "USER_OPENID", nickname: "测试用户", role: "admin" },
  message: [
    { type: "at", qq: "123456", _raw_user_id: "AT_USER_OPENID", username: "被提及用户" },
    { type: "text", text: "hello" },
  ],
  raw_message: "hello",
  raw,
})
const groupScope = { groupOpenId: "GROUP_OPENID" }
const restored = await getRecordByMsgId(bot, "message-1", groupScope)
assert.equal(restored.user_id, "USER_OPENID")
assert.equal(restored.sender.nickname, "测试用户")
assert.equal(restored.sender.card, "旧记录群昵称")
assert.equal(typeof restored.reply, "function")
assert.equal(restored.message[0].qq, "AT_USER_OPENID")
assert.equal(restored.message[0]._raw_user_id, "AT_USER_OPENID")

assert.equal((await getRecordByMsgIdx(bot, "idx-1", groupScope)).message_id, "message-1")
assert.equal((await getRecordByMsgId(bot, "message-1", groupScope)).msg_idx, "idx-1")
assert.equal(isReferenceMessageIndex("REFIDX_reference"), true)
assert.equal(isReferenceMessageIndex("TMP_reference"), true)
assert.equal(isReferenceMessageIndex("ROBOT1.0_message"), false)
assert.equal(await getRecordByMsgId(bot, "REFIDX_reference", groupScope), null)
assert.equal([...redisStore.keys()].some(key => key.startsWith("QQBot:msg")), false)

const groupFile = path.join(
  messageStoreRoot,
  "10000",
  "messages",
  "groups",
  "GROUP_OPENID",
  "1970-01-01.jsonl",
)
const firstStoredLine = JSON.parse((await fs.readFile(groupFile, "utf8")).trim())
assert.equal(firstStoredLine.group_openid, "GROUP_OPENID")
assert.equal(firstStoredLine.sender.user_openid, "USER_OPENID")
assert.equal(firstStoredLine.raw.messageid, "message-1")
assert.equal(firstStoredLine.raw.nested.keep, "kept")
assert.equal("auth_token" in firstStoredLine.raw, false)
assert.equal("authToken" in firstStoredLine.raw.nested, false)
assert.deepEqual(firstStoredLine.raw.messagescene.ext, ["msgidx=idx-1"])
assert.equal("user_id" in firstStoredLine.sender, false)
assert.equal(firstStoredLine.message[0].user_openid, "AT_USER_OPENID")
assert.equal("qq" in firstStoredLine.message[0], false)

await saveMsgRecord(bot, {
  direction: "incoming",
  scene: "private",
  self_id: "10000",
  time: 123,
  message_id: "private-stored",
  user_openid: "FRIEND_OPENID",
  sender: { user_openid: "FRIEND_OPENID", nickname: "好友" },
  message: [{ type: "text", text: "private" }],
  raw_message: "private",
})
const privateFile = path.join(
  messageStoreRoot,
  "10000",
  "messages",
  "users",
  "FRIEND_OPENID",
  "1970-01-01.jsonl",
)
assert.equal(JSON.parse((await fs.readFile(privateFile, "utf8")).trim()).user_openid, "FRIEND_OPENID")

await saveMsgRecord(bot, {
  direction: "outgoing",
  scene: "private",
  self_id: "10000",
  time: 126,
  msg_idx: "private-contact-idx",
  message_id: "private-contact-message",
  user_openid: "FRIEND_OPENID",
  sender: { user_openid: "BOT_OPENID", nickname: "QQBot", bot: true },
  message: [{ type: "text", text: "联系主人消息(J0MBC)" }],
  raw_message: "联系主人消息(J0MBC)\n消息内容:\n114514",
})

const parserBot = Object.create(sdk.Bot.prototype)
parserBot.removeAt = () => {}
parserBot.logger = { info () {}, warn () {}, debug () {} }
let privateEvent
parserBot.em = (name, data) => {
  assert.equal(name, "message.private.friend")
  privateEvent = data
}
parserBot.dispatchEvent("C2C_MESSAGE_CREATE", {
  id: "private-event",
  d: {
    id: "private-quoted-reply",
    content: "#回复 11144",
    author: { id: "FRIEND_OPENID", user_openid: "FRIEND_OPENID", username: "主人" },
    timestamp: new Date(127_000).toISOString(),
    message_scene: {
      ext: [
        "msg_idx=private-reply-idx",
        "ref_msg_idx=private-contact-idx",
        "auth_token=private-secret",
      ],
    },
  },
})
assert.equal(privateEvent.sender.user_name, "主人")
await makeMessage(adapter, "10000", privateEvent)
assert.equal(emitted.sender.nickname, "主人")
assert.equal(Object.hasOwn(emitted.sender, "card"), false)
assert.equal(emitted.source.seq, "private-contact-message")
assert.equal(emitted.source.message, "联系主人消息(J0MBC)\n消息内容:\n114514")
assert.equal((await emitted.getReply()).raw_message, "联系主人消息(J0MBC)\n消息内容:\n114514")
const storedPrivateReply = await getRecordByMsgId(bot, "private-quoted-reply", {
  userOpenId: "FRIEND_OPENID",
})
assert.equal(storedPrivateReply.sender.nickname, "主人")
assert.equal((await storedPrivateReply.getReply()).message_id, "private-contact-message")

parserBot.dispatchEvent("C2C_MESSAGE_CREATE", {
  id: "private-no-nickname-event",
  d: {
    id: "private-no-nickname",
    content: "你好",
    author: { id: "FRIEND_OPENID", user_openid: "FRIEND_OPENID" },
    timestamp: new Date(128_000).toISOString(),
  },
})
await makeMessage(adapter, "10000", privateEvent)
assert.equal(Object.hasOwn(emitted.sender, "nickname"), false)

await saveMsgRecord(bot, {
  direction: "outgoing",
  scene: "group",
  self_id: "10000",
  time: 125,
  msg_idx: "outgoing-idx",
  message_id: "outgoing-stored",
  group_openid: "GROUP_OPENID",
  sender: { user_openid: "BOT_OPENID", nickname: "QQBot", bot: true },
  message: [{ type: "text", text: "sent" }],
  raw_message: "sent",
  raw_request: {
    message_reference: { message_id: "message-1" },
    content: "sent",
    auth_token: "request-secret",
  },
  raw_response: {
    id: "outgoing-stored",
    ext_info: { ref_idx: "outgoing-idx" },
    authToken: "response-secret",
  },
})
const storedOutgoing = await getRecordByMsgId(bot, "outgoing-stored", groupScope)
assert.equal(storedOutgoing.raw_request.content, "sent")
assert.equal(storedOutgoing.raw_response.id, "outgoing-stored")
assert.equal("auth_token" in storedOutgoing.raw_request, false)
assert.equal("authToken" in storedOutgoing.raw_response, false)
assert.equal(storedOutgoing.raw.id, "outgoing-stored")

const videoBuffer = Buffer.alloc(1024, 1)
await saveMsgRecord(bot, {
  direction: "outgoing",
  scene: "private",
  self_id: "10000",
  time: 128,
  message_id: "binary-video",
  user_openid: "FRIEND_OPENID",
  sender: { user_openid: "BOT_OPENID", nickname: "QQBot", bot: true },
  message: [{ type: "video", file: videoBuffer }],
  raw_message: "[视频]",
  raw_request: [{ type: "video", data: { file: videoBuffer } }],
})
const binaryLine = (await fs.readFile(privateFile, "utf8"))
  .split(/\r?\n/)
  .find(line => line.includes('"message_id":"binary-video"'))
const storedBinary = JSON.parse(binaryLine)
assert.deepEqual(storedBinary.message[0].file, { type: "Buffer", byteLength: 1024 })
assert.deepEqual(storedBinary.raw_request[0].data.file, { type: "Buffer", byteLength: 1024 })
assert.equal(binaryLine.length < 2000, true)

// 使用内置 SDK 的真实撤回方法，只模拟 HTTP 请求。
const sender = { sep: ":" }
installMessageSender(sender)
const deletes = []
const recallSdk = Object.create(sdk.Bot.prototype)
recallSdk.request = {
  async delete (url) {
    deletes.push(url)
    if (deletes.length === 1) throw new Error("request failed")
    return { status: 200 }
  },
}
const friend = { self_id: "10000", user_id: "10000:FRIEND_OPENID", bot: { ...bot, sdk: recallSdk } }
const privateScope = { userOpenId: "FRIEND_OPENID" }
assert.deepEqual(await sender.recallFriendMsg(friend, ["binary-video", "private-contact-message"]), [false, true])
assert.deepEqual(deletes, [
  "/v2/users/FRIEND_OPENID/messages/binary-video",
  "/v2/users/FRIEND_OPENID/messages/private-contact-message",
])
assert.ok(await getRecordByMsgId(bot, "binary-video", privateScope))
assert.equal(await getRecordByMsgId(bot, "private-contact-message", privateScope), null)
assert.deepEqual(await sender.recallFriendMsg(friend, "binary-video"), [true])
assert.equal(await getRecordByMsgId(bot, "binary-video", privateScope), null)

await saveMsgRecord(bot, {
  direction: "incoming",
  scene: "group",
  self_id: "10000",
  time: 124,
  msg_idx: "idx-2",
  ref_msg_idx: "idx-1",
  message_id: "message-reply",
  group_openid: "GROUP_OPENID",
  sender: { user_openid: "USER_OPENID", nickname: "测试用户" },
  message: [{ type: "text", text: "reply" }],
  raw_message: "reply",
})
const quoted = await getRecordByMsgId(bot, "message-reply", groupScope)
assert.equal(quoted.source.seq, "message-1")
assert.equal((await quoted.getReply()).raw_message, "hello")

const attachmentElement = {
  msg_idx: "missing-image-idx",
  content: "",
  attachments: [{
    content: "",
    content_type: "image/jpeg",
    filename: "test.jpg",
    width: 4037,
    height: 2000,
    size: 691538,
    url: "https://multimedia.nt.qq.com.cn/download?test",
  }],
}
assert.deepEqual(parseElementMessage(attachmentElement), [{
  type: "image",
  url: "https://multimedia.nt.qq.com.cn/download?test",
  file: "https://multimedia.nt.qq.com.cn/download?test",
  name: "test.jpg",
  width: 4037,
  height: 2000,
  size: 691538,
}])

const quotedForwardElement = {
  content: `=== 消息 1 ===
[消息内容] [群聊的聊天记录]
[消息类型] 引用消息
[关联消息]
--- 第1条 ---
    [发送者] 我爱你
    [附件1] 类型:图片 文件名:9C17183E.jpg 尺寸:1440x1920 大小:407.2KB URL:https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=image&rkey=temporary&spec=0
--- 第2条 ---
    [消息内容] 原神送5自选限定五星了
    [发送者] 我爱你`,
}
assert.deepEqual(parseElementMessage(quotedForwardElement, { parseReferenceForward: true }), [{
  type: "node",
  title: "[群聊的聊天记录]",
  data: [{
    nickname: "我爱你",
    message: [{
      type: "image",
      file: "https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=image&rkey=temporary&spec=0",
      url: "https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=image&rkey=temporary&spec=0",
      name: "9C17183E.jpg",
      width: 1440,
      height: 1920,
      size_text: "407.2KB",
    }],
  }, {
    nickname: "我爱你",
    message: [{ type: "text", text: "原神送5自选限定五星了" }],
  }],
}])

await makeMessage(adapter, "10000", {
  id: "quoted-forward-question",
  post_type: "message",
  message_type: "group",
  sub_type: "normal",
  raw_message: "里面图片说了什么",
  message: [{ type: "text", data: { text: "里面图片说了什么" } }],
  sender: { user_id: "USER_OPENID", permissions: ["normal"] },
  author: { username: "测试用户", member_role: "member" },
  group_id: "GROUP_OPENID",
  timestamp: 790,
  message_scene: {
    ext: ["msg_idx=quoted-forward-question-idx", "ref_msg_idx=missing-forward-idx"],
  },
  msg_elements: [{ ...quotedForwardElement, msg_idx: "missing-forward-idx" }],
})
const quotedForwardReply = await emitted.getReply()
assert.equal(quotedForwardReply.message[0].type, "node")
assert.equal(quotedForwardReply.message[0].data[0].message[0].type, "image")

await makeMessage(adapter, "10000", {
  post_type: "message",
  message_type: "group",
  sub_type: "normal",
  message_id: "live-image-reply",
  raw_message: "图里有什么",
  message: [{ type: "text", data: { text: "图里有什么" } }],
  sender: { user_id: "USER_OPENID", permissions: ["normal"] },
  author: { username: "测试用户", member_nickname: "当前群昵称", member_role: "member" },
  group_id: "GROUP_OPENID",
  timestamp: 789,
  message_scene: {
    ext: [
      "msg_idx=live-image-reply-idx",
      "ref_msg_idx=missing-live-image-idx",
      "auth_token=live-secret",
    ],
  },
  msg_elements: [{ ...attachmentElement, msg_idx: "missing-live-image-idx" }],
})
assert.equal(emitted.source.message, "[图片]")
assert.equal(emitted.sender.card, "当前群昵称")
assert.equal(Object.hasOwn(emitted.source, "seq"), false)
assert.deepEqual((await emitted.getReply()).message, parseElementMessage(attachmentElement))
assert.equal((await emitted.getReply()).msg_idx, "missing-live-image-idx")
const liveStoredRecord = (await fs.readFile(groupFile, "utf8"))
  .trim()
  .split(/\r?\n/)
  .map(line => JSON.parse(line))
  .find(record => record.message_id === "live-image-reply")
assert.equal(liveStoredRecord.sender.card, "当前群昵称")
assert.equal((await getRecordByMsgId(bot, "live-image-reply", groupScope)).sender.card, "当前群昵称")
assert.equal(liveStoredRecord.raw.msg_elements[0].attachments[0].filename, "test.jpg")
assert.deepEqual(liveStoredRecord.raw.message_scene.ext, [
  "msg_idx=live-image-reply-idx",
  "ref_msg_idx=missing-live-image-idx",
])

await makeMessage(adapter, "10000", {
  id: "ROBOT1.0_official-message-id",
  message_id: "REFIDX_not-a-message-id",
  post_type: "message",
  message_type: "group",
  sub_type: "normal",
  raw_message: "官方 ID 优先",
  message: [{ type: "text", data: { text: "官方 ID 优先" } }],
  sender: { user_id: "USER_OPENID", permissions: ["normal"] },
  author: { username: "测试用户", member_role: "member" },
  group_id: "GROUP_OPENID",
  timestamp: 790,
  message_scene: { ext: ["msg_idx=official-id-idx"] },
})
assert.equal(emitted.message_id, "ROBOT1.0_official-message-id")
assert.equal(
  (await getRecordByMsgId(bot, "ROBOT1.0_official-message-id", groupScope)).raw_message,
  "官方 ID 优先",
)
assert.equal(await getRecordByMsgId(bot, "REFIDX_not-a-message-id", groupScope), null)
assert.equal(await markMsgRecordRecalled(bot, "REFIDX_not-a-message-id", groupScope), false)

const officialRawId = await adaptMessageRecord(adapter, bot, {
  version: MESSAGE_RECORD_VERSION,
  direction: "incoming",
  scene: "group",
  self_id: "10000",
  raw: {
    id: "ROBOT1.0_raw-official-id",
    message_id: "REFIDX_raw-reference-index",
    group_id: "GROUP_OPENID",
    user_id: "USER_OPENID",
    timestamp: 791,
    message: [{ type: "text", text: "raw id" }],
  },
})
assert.equal(officialRawId.message_id, "ROBOT1.0_raw-official-id")

await makeMessage(adapter, "10000", {
  id: "ROBOT1.0_exact-reference-reply",
  post_type: "message",
  message_type: "group",
  sub_type: "normal",
  raw_message: "精确引用",
  message: [{ type: "text", data: { text: "精确引用" } }],
  sender: { user_id: "USER_OPENID", permissions: ["normal"] },
  author: { username: "测试用户", member_role: "member" },
  group_id: "GROUP_OPENID",
  timestamp: 792,
  message_scene: { ext: ["msg_idx=exact-reference-reply-idx", "ref_msg_idx=idx-1"] },
})
assert.equal(emitted.source.seq, "message-1")
assert.equal(emitted.source.message, "hello")

assert.equal(await markMsgRecordRecalled(bot, "message-1", groupScope), true)
assert.equal(await getRecordByMsgId(bot, "message-1", groupScope), null)
const storedAfterRecall = (await Promise.all(
  (await fs.readdir(path.dirname(groupFile)))
    .filter(file => file.endsWith(".jsonl"))
    .map(file => fs.readFile(path.join(path.dirname(groupFile), file), "utf8")),
))
  .flatMap(content => content.trim().split(/\r?\n/))
  .filter(Boolean)
  .map(line => JSON.parse(line))
assert.equal(storedAfterRecall.some(record => record.type === "message" && record.message_id === "message-1"), true)
assert.equal(storedAfterRecall.some(record => record.type === "recall" && record.message_id === "message-1"), true)

function getLocalDayTime (offset) {
  const date = new Date()
  date.setHours(12, 0, 0, 0)
  date.setDate(date.getDate() + offset)
  return Math.floor(date.getTime() / 1000)
}

function getLocalDayName (offset) {
  const date = new Date(getLocalDayTime(offset) * 1000)
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-")
}

adapter.config.messageRetentionDays = 0
for (let offset = -8; offset < 0; offset++) {
  await saveMsgRecord(bot, {
    direction: "incoming",
    scene: "group",
    self_id: "retention-bot",
    time: getLocalDayTime(offset),
    message_id: `retention-${offset}`,
    group_openid: "RETENTION_GROUP",
    message: [],
    raw_message: "retention",
  })
}
adapter.config.messageRetentionDays = 7
await saveMsgRecord(bot, {
  direction: "incoming",
  scene: "group",
  self_id: "retention-bot",
  time: getLocalDayTime(0),
  message_id: "retention-0",
  group_openid: "RETENTION_GROUP",
  message: [],
  raw_message: "retention",
})
const retentionDirectory = path.join(
  messageStoreRoot,
  "retention-bot",
  "messages",
  "groups",
  "RETENTION_GROUP",
)
assert.deepEqual(
  (await fs.readdir(retentionDirectory)).sort(),
  Array.from({ length: 7 }, (_, index) => `${getLocalDayName(index - 6)}.jsonl`),
)
await saveMsgRecord(bot, {
  direction: "incoming",
  scene: "group",
  self_id: "retention-bot",
  time: getLocalDayTime(-8),
  message_id: "late-expired-record",
  group_openid: "RETENTION_GROUP",
  message: [],
  raw_message: "late expired record",
})
assert.deepEqual(
  (await fs.readdir(retentionDirectory)).sort(),
  Array.from({ length: 7 }, (_, index) => `${getLocalDayName(index - 6)}.jsonl`),
)

adapter.config.messageRetentionDays = 0
for (const offset of [-8, 0]) {
  await saveMsgRecord(bot, {
    direction: "incoming",
    scene: "private",
    self_id: "permanent-bot",
    time: getLocalDayTime(offset),
    message_id: `permanent-${offset}`,
    user_openid: "PERMANENT_USER",
    message: [],
    raw_message: "permanent",
  })
}
assert.deepEqual(
  (await fs.readdir(path.join(
    messageStoreRoot,
    "permanent-bot",
    "messages",
    "users",
    "PERMANENT_USER",
  ))).sort(),
  [`${getLocalDayName(-8)}.jsonl`, `${getLocalDayName(0)}.jsonl`],
)

const outgoing = await adaptMessageRecord(adapter, bot, {
  version: MESSAGE_RECORD_VERSION,
  direction: "outgoing",
  scene: "group",
  self_id: "10000",
  msg_idx: "idx-2",
  message_id: "message-2",
  raw: { id: "message-2", timestamp: 456 },
  payload: { message: [{ type: "text", text: "sent" }], raw_message: "sent" },
  context: {
    user_id: "10000",
    raw_user_id: "BOT_OPENID",
    group_id: "123456",
    raw_group_id: "GROUP_OPENID",
    nickname: "QQBot",
  },
})
assert.equal(outgoing.user_id, "10000")
assert.equal(outgoing.sender.bot, true)
assert.equal(outgoing.group_id, "123456")
assert.equal(outgoing.raw_message, "sent")

const legacy = await adaptMessageRecord(adapter, bot, {
  msgidx: "old-idx",
  messageid: "old-message",
  userid: "OLD_USER",
  rawuserid: "OLD_OPENID",
  groupid: "654321",
  rawgroupid: "OLD_GROUP_OPENID",
  sender: { userid: "OLD_USER", nickname: "旧缓存" },
  message: [{ type: "text", text: "legacy" }],
  rawmessage: "legacy",
})
assert.equal(legacy.message_id, "old-message")
assert.equal(legacy.user_id, "OLD_USER")
assert.equal(legacy.sender.user_id, "OLD_USER")

console.log("messageRecord tests passed")
