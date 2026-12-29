import { RawMessageType } from "qq-official-bot"
import { applyUinMapping, getAppid, getMappedUin } from "./uinMap.js"
import { getGroupUin } from "./groupMap.js"
import { emitEvent } from "./eventContext.js"
import {
  parseSceneExt,
  parseQuotedMessage,
  parseElementMessage,
  getElementBrief,
  saveMsgRecord,
  getRecordByMsgIdx,
  getReplyContext,
  isReferenceMessageIndex,
  resolveMessageImages,
} from "./messageStore.js"
import { sanitizeRawMessage } from "./messageRecord.js"
import { replyImageLookup } from "./imageHistory.js"
import { makeStreamReplyPayload } from "./streamMessage.js"

export async function makeMessage(adapter, id, event) {
  const officialMessageId = [event.id, event.message_id]
    .find(value => value && !isReferenceMessageIndex(value))
  const data = {
    raw: event,
    bot: Bot[id],
    self_id: id,
    post_type: event.post_type,
    message_type: event.message_type,
    sub_type: event.sub_type,
    /** 官方事件体 id 才是真实消息 ID；REFIDX/TMP 仅为引用索引。 */
    message_id: officialMessageId,
    _reply_received_at: Date.now(),
    get user_id () {
      return this.sender.user_id
    },
    message: [],
    raw_message: event.raw_message,
  }

  await buildMessageSegments(data, event, id)

  switch (data.message_type) {
    case "private":
      if (data.sub_type === "friend") {
        if (await makeFriendMessage(adapter, data, event)) return
      } else {
        await makeDirectMessage(adapter, data, event)
      }
      break
    case "group":
      if (await makeGroupMessage(adapter, data, event)) return
      break
    case "guild":
      await makeGuildMessage(adapter, data, event)
      break
    default:
      Bot.makeLog("warn", ["未知消息", event], id)
      return
  }

  emitEvent(`${data.post_type}.${data.message_type}.${data.sub_type}`, data)
}

async function buildMessageSegments(data, event, id) {
  const parts = Array.isArray(event.message) ? event.message : []
  const mentioned = new Set()
  // 只按 SDK 段顺序转换。转发外层的 event.attachments 是兼容字段，不能再追加。
  for (const part of parts) {
    if (!part?.type) continue
    const segment = { ...part.data, type: part.type }
    switch (segment.type) {
      case "at":
        await normalizeAtSegment(data, segment, id)
        for (const alias of mentionIds(segment, id)) mentioned.add(alias)
        break
      case "forward":
        data.message.push(makeForwardSegment(segment))
        continue
      case "image":
        if (segment.imageSource === "inline" || segment.imageinfo != null ||
            (segment.imageInfo != null && (typeof segment.imageInfo !== "object" || Array.isArray(segment.imageInfo)))) {
          segment.imageSource = "inline"
          delete segment.imageInfo
          delete segment.imageinfo
        }
        if (segment.url && !segment.file) segment.file = segment.url
        break
    }
    data.message.push(segment)
  }

  // 正文里重复出现的 @ 保持原位，仅补充未出现在正文的网关提及。
  if (!Array.isArray(event.mentions)) return
  const fallback = []
  for (const mention of event.mentions) {
    const aliases = mentionIds(mention, id)
    if (!aliases.length) continue
    const exists = aliases.some(alias => mentioned.has(alias))
    for (const alias of aliases) mentioned.add(alias)
    if (exists) continue
    const segment = { type: "at", user_id: aliases[0], username: mention.username, is_you: mention.is_you }
    await normalizeAtSegment(data, segment, id)
    fallback.push(segment)
  }
  data.message.unshift(...fallback)
}

function mentionIds (mention, selfId) {
  if (!mention || typeof mention !== "object" || Array.isArray(mention)) return []
  if (mention.scope === "all" || mention.user_id === "all") return ["all"]
  const self = mention.is_you === true || mention.is_you === "true"
  return [mention.id, mention.member_openid, mention.user_openid, mention.user_id, mention._raw_user_id, mention.qq, self && selfId]
    .filter(value => (typeof value === "string" && value.trim()) || Number.isSafeInteger(value))
    .map(String)
}

function makeForwardSegment(forward) {
  return {
    type: "node",
    title: forward.title,
    data: (Array.isArray(forward.nodes) ? forward.nodes : []).map(node => {
      const message = []
      if (node.content) message.push({ type: "text", text: node.content })
      if (Array.isArray(node.attachments))
        for (const attachment of node.attachments)
          message.push(makeForwardAttachmentSegment(attachment))
      if (Array.isArray(node.children) && node.children.length)
        message.push(makeForwardSegment({ nodes: node.children }))
      return {
        nickname: node.sender_name || "匿名消息",
        message,
      }
    }),
  }
}

function makeForwardAttachmentSegment(attachment) {
  const name = attachment.file_name || `${attachment.raw_type || "附件"}${attachment.index || ""}`
  if (!attachment.url) {
    const size = attachment.size_text ? `，大小：${attachment.size_text}` : ""
    return { type: "text", text: `[${attachment.raw_type || "附件"}：${name}${size}]` }
  }

  return {
    type: attachment.type || "file",
    file: attachment.url,
    url: attachment.url,
    name,
    ...(attachment.imageInfo ? { imageInfo: attachment.imageInfo } : {}),
    ...(attachment.width ? { width: attachment.width } : {}),
    ...(attachment.height ? { height: attachment.height } : {}),
    ...(attachment.animated !== undefined ? { animated: attachment.animated } : {}),
  }
}

async function normalizeAtSegment(data, segment, id) {
  const isAll = segment.user_id === "all" || segment.qq === "all"
  const isSelf = (segment.is_you === true || segment.is_you === "true") && !isAll
  const rawUserId = String(isSelf ? id : segment.user_id || segment.qq || "")
  if (data.message_type === "group") {
    segment._raw_user_id = rawUserId
    segment.qq = await getMappedUin(getAppid(data.bot || id), rawUserId) || rawUserId
  } else {
    segment.qq = `qg_${rawUserId}`
  }
}

function normalizeGroupRole(event) {
  const role = event.author?.member_role || event.sender?.member_role || event.sender?.role
  if (role) return role

  const permissions = event.sender?.permissions
  if (Array.isArray(permissions)) {
    if (permissions.includes("owner")) return "owner"
    if (permissions.includes("admin")) return "admin"
    if (permissions.includes("member")) return "member"
  } else if (typeof permissions === "string") {
    return permissions
  }

  return undefined
}

function formatAtLog(segment) {
  const id = segment.qq || segment._raw_user_id || segment.user_id
  if (id === "all") return `@${segment.username || "全体成员"}`
  if (!segment.username) return `@${id}`
  return `@${segment.username}(${id})`
}

function formatStructuredMessageLog(message) {
  if (!message.every(segment => segment.type === "at" || segment.type === "text")) return
  return message
    .map(segment => segment.type === "at" ? formatAtLog(segment) : segment.text || "")
    .join("")
}

function nudgeOpenid(user) {
  return user?.id || user?.member_openid || user?.user_openid
}

function isPoke(event) {
  return event.raw_message_type === RawMessageType.Nudge
}

function senderOpenid(event) {
  if (event.sender.user_id || !isPoke(event)) return event.sender.user_id
  return nudgeOpenid(event.nudge?.from) || nudgeOpenid(event.author)
}

async function makeFriendMessage(adapter, data, event) {
  const rawOpenid = senderOpenid(event)
  const nickname = event.author?.username || event.sender?.user_name
  data.sender = { user_id: rawOpenid, ...(nickname ? { nickname } : {}) }
  data._raw_user_id = rawOpenid

  data.reply = msg =>
    adapter.sendFriendMsg({ ...data, user_id: rawOpenid }, msg)
  data.streamReply = (payload, options) =>
    adapter.sendFriendStreamMsg(
      { ...data, user_id: rawOpenid },
      makeStreamReplyPayload(payload, data),
      options,
    )

  await applyUinMapping(data, rawOpenid)
  await adapter.setFriendMap(data)
  await attachReplyContext(data, event, "private")

  if (isPoke(event)) return emitPokeNotice(data)

  const senderName = data.sender.nickname ? `${data.sender.nickname}(${data.user_id})` : data.user_id
  Bot.makeLog("info", `好友消息：[${senderName}] ${data.raw_message}`, data.self_id)
  return false
}

// 网关类型 104 已确定是戳一戳，nudge 可能缺少动作或参与方信息。
async function emitPokeNotice(data) {
  const { nudge, event_id, timestamp } = data.raw
  const to = nudgeOpenid(nudge?.to)
  const group = data.message_type === "group"
  const isYou = nudge?.to?.is_you
  const isSelf = !group || isYou === true || isYou === "true" || (!to && isYou == null)
  const target = isSelf ? data.self_id : await getMappedUin(getAppid(data.bot), to) || to

  // 消息已入库，通知保留被动回复凭据，不把提示文字交给命令匹配。
  delete data.message
  delete data.message_type
  Object.assign(data, {
    post_type: "notice",
    notice_type: group ? "group" : "friend",
    sub_type: "poke",
    event_id,
    notice_id: event_id || data.message_id,
    time: timestamp,
    action: nudge?.action || "戳一戳",
    operator_id: data.user_id,
    _raw_operator_id: data._raw_user_id,
    target_id: target,
    _raw_target_id: to,
  })
  const scene = group ? `群戳一戳：[${data.group_id}]` : "好友戳一戳："
  Bot.makeLog("info", `${scene}${data.operator_id} => ${data.target_id}`, data.self_id)
  emitEvent(`notice.${data.notice_type}.poke`, data)
  return true
}

async function makeGroupMessage(adapter, data, event) {
  const rawOpenid = senderOpenid(event)
  const groupOpenid = event.group_openid || event.group_id
  data._raw_user_id = rawOpenid
  const role = normalizeGroupRole(event)
  const nickname = event.author?.username || event.sender?.user_name
  const card = event.sender?.member_nickname || event.author?.member_nickname
  data.sender = {
    user_id: rawOpenid,
    nickname,
    ...(card ? { card } : {}),
    role,
    member_role: role,
    permissions: event.sender?.permissions,
    bot: event.author?.bot,
    union_openid: event.author?.union_openid,
    /** 兼容 oicq 的 member.is_owner / member.is_admin 鉴权 (loader.js filtPermission) */
    is_owner: role === "owner",
    is_admin: role === "owner" || role === "admin",
  }
  await applyUinMapping(data, rawOpenid)

  data.group_id = groupOpenid
  data._raw_group_id = groupOpenid
  const realGroupUin = await getGroupUin(data.bot || data.self_id, groupOpenid)
  if (realGroupUin) {
    data.group_id = realGroupUin
  }
  try {
    const group = await adapter.getGroupInfo(data, false, true)
    data.group_name = group.group_name
  } catch (err) {
    Bot.makeLog("debug", ["获取群基本信息失败", groupOpenid, err], data.self_id)
  }
  data.reply = msg =>
    adapter.sendGroupMsg(
      {
        ...data,
        group_id: groupOpenid,
        user_id: rawOpenid,
      },
      msg,
    )
  data.recall = () =>
    adapter.recallGroupMsg({ ...data, group_id: groupOpenid }, data.message_id)
  await attachReplyContext(data, event, "group")
  await adapter.setGroupMap(data)

  if (isPoke(event)) return emitPokeNotice(data)

  const messageLog = formatStructuredMessageLog(data.message) ?? data.raw_message
  const displayName = data.sender.card || data.sender.nickname
  const senderName = displayName ? `${displayName}(${data.user_id})` : data.user_id
  const groupName = data.group_name ? `${data.group_name}(${data.group_id})` : data.group_id
  Bot.makeLog(
    "info",
    `群消息：[${groupName}, ${senderName}] ${messageLog}`,
    data.self_id,
  )
  return false
}

function makeStoredSender (data) {
  return {
    user_openid: String(data._raw_user_id || ""),
    ...(data.sender?.nickname ? { nickname: data.sender.nickname } : {}),
    ...(data.sender?.card ? { card: data.sender.card } : {}),
    ...(data.sender?.role ? { role: data.sender.role } : {}),
    ...(data.sender?.bot !== undefined ? { bot: data.sender.bot } : {}),
  }
}

async function saveIncomingRecord (data, event, scene) {
  const { msg_idx, ref_msg_idx } = parseSceneExt(event)
  return saveMsgRecord(data.bot || data.self_id, {
    direction: "incoming",
    scene,
    self_id: data.self_id,
    time: event.timestamp || event.time,
    message_id: data.message_id,
    msg_idx,
    ref_msg_idx,
    group_openid: scene === "group" ? data._raw_group_id : undefined,
    user_openid: scene === "private" ? data._raw_user_id : undefined,
    sender: makeStoredSender(data),
    message: sanitizeRawMessage(data.message),
    raw_message: data.raw_message,
    raw: sanitizeRawMessage(event),
  })
}

/** 持久化消息，并为带引用的群聊或好友私聊消息挂载 e.source / e.getReply()。 */
async function attachReplyContext (data, event, scene) {
  const { ref_msg_idx } = parseSceneExt(event)
  await saveIncomingRecord(data, event, scene)

  if (!ref_msg_idx) return
  const scope = scene === "private"
    ? { userOpenId: data._raw_user_id }
    : { groupOpenId: data._raw_group_id }
  const elements = Array.isArray(event.msg_elements)
    ? event.msg_elements.filter(item => item && typeof item === "object" && !Array.isArray(item))
    : []
  const el = elements.find(i => i?.msg_idx === ref_msg_idx)
    || (elements.length === 1 && !elements[0]?.msg_idx ? elements[0] : undefined)
  const preferred = replyImageLookup(el)
  const { recalled, message: stored } = await getReplyContext(data.bot || data.self_id, ref_msg_idx, scope, preferred)
  if (recalled) return
  if (stored?.message_id && !isReferenceMessageIndex(stored.message_id)) {
    data.source = {
      user_id: stored.user_id,
      time: stored.time,
      /** QQBot 无消息序号，以 message_id 顶替，配合 group.getChatHistory 查询持久化记录。 */
      seq: stored.message_id,
      rand: 1,
      message: stored.raw_message,
    }
    data.getReply = () => getRecordByMsgIdx(data.bot || data.self_id, ref_msg_idx, scope, preferred)
    return
  }

  // 仅有 parallel_message 时 SDK 也可能提供快照。存在多个原始元素时要求索引匹配。
  if (elements.length && !el) return
  const preview = parseQuotedMessage(event.quoted_message, ref_msg_idx)
  const message = preview.length ? preview : parseElementMessage(el, { parseReferenceForward: true })
  if (!message.length) return
  const rawMessage = getElementBrief(preview.length ? undefined : el, message)
  const fallback = {
    message,
    raw_message: rawMessage,
    sender: {},
    time: event.timestamp,
    ...(scene === "private" ? { user_id: data.user_id } : { group_id: data.group_id }),
    msg_idx: ref_msg_idx,
  }
  data.source = {
    user_id: "",
    time: event.timestamp,
    rand: 1,
    message: rawMessage,
  }
  data.getReply = async () => ({
    ...fallback,
    message: await resolveMessageImages(data.bot || data.self_id, message, scope, 0, preferred),
  })
}

async function makeDirectMessage(adapter, data, event) {
  data.sender = {
    ...data.bot.fl.get(`qg_${event.sender.user_id}`),
    ...event.sender,
    user_id: `qg_${event.sender.user_id}`,
    nickname: event.sender.user_name,
    avatar: event.author?.avatar,
    guild_id: event.guild_id,
    channel_id: event.channel_id,
    src_guild_id: event.src_guild_id,
  }
  Bot.makeLog(
    "info",
    `频道私聊消息：[${data.sender.nickname}(${data.user_id})] ${data.raw_message}`,
    data.self_id,
  )

  data.reply = msg =>
    adapter.sendDirectMsg(
      {
        ...data,
        user_id: event.user_id,
        guild_id: event.guild_id,
        channel_id: event.channel_id,
      },
      msg,
    )
  await adapter.setFriendMap(data)
}

async function makeGuildMessage(adapter, data, event) {
  data.message_type = "group"
  data.sender = {
    ...data.bot.fl.get(`qg_${event.sender.user_id}`),
    ...event.sender,
    user_id: `qg_${event.sender.user_id}`,
    nickname: event.sender.user_name,
    card: event.member?.nick,
    avatar: event.author?.avatar,
    src_guild_id: event.guild_id,
    src_channel_id: event.channel_id,
  }
  data.group_id = `qg_${event.guild_id}-${event.channel_id}`
  Bot.makeLog(
    "info",
    `频道消息：[${data.group_id}, ${data.sender.nickname}(${data.user_id})] ${data.raw_message}`,
    data.self_id,
  )
  data.reply = msg =>
    adapter.sendGuildMsg(
      {
        ...data,
        guild_id: event.guild_id,
        channel_id: event.channel_id,
      },
      msg,
    )
  await adapter.setFriendMap(data)
  await adapter.setGroupMap(data)
}
