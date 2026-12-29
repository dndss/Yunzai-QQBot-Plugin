import fs from "node:fs/promises"
import path from "node:path"
import { parseForwardAttachment, parseImageUrl } from "qq-official-bot"

import { adaptMessageRecord, getRawSceneIndexes, sanitizeRawMessage } from "./messageRecord.js"
import { buildImageHistory, mapMessageImages } from "./imageHistory.js"

export const JSONL_MESSAGE_RECORD_VERSION = 1

let messageStoreRoot = path.resolve("data", "bots")
const writeQueues = new Map()
const imageIndexes = new Map()
const MAX_IMAGE_CONVERSATIONS = 16
const cleanupTokens = new Map()
let cleanupTokenDate = ""
const RECALLED = Symbol("recalled")

/** QQ 群引用索引不是消息 ID，不能用于被动回复、撤回或按消息 ID 查询。 */
export function isReferenceMessageIndex (value) {
  return /^(?:REFIDX_|TMP_)/.test(String(value || ""))
}

/** 仅供测试或嵌入方覆盖默认 data/bots 根目录。 */
export function setMessageStoreRoot (directory) {
  imageIndexes.clear()
  messageStoreRoot = path.resolve(directory)
}

export function getMessageStoreRoot () {
  return messageStoreRoot
}

function getBotId (botOrId, record = {}) {
  return String(
    record.self_id ||
    (typeof botOrId === "object" ? botOrId?.uin || botOrId?.self_id : botOrId) ||
    "",
  )
}

function encodePathSegment (value, label) {
  const source = String(value || "")
  if (!source) throw new TypeError(`${label} 不能为空`)
  if (source === "." || source === "..") throw new TypeError(`${label} 无效`)
  return source
    .replace(/[<>:"/\\|?*%\u0000-\u001f]/g, char =>
      `%${char.codePointAt(0).toString(16).toUpperCase().padStart(2, "0")}`)
    .replace(/[. ]+$/g, value => [...value]
      .map(char => `%${char.codePointAt(0).toString(16).toUpperCase().padStart(2, "0")}`)
      .join(""))
}

function getRecordTime (record) {
  const value = Number(record.time ?? record.timestamp)
  if (!Number.isFinite(value) || value <= 0) return Date.now()
  return value < 1e12 ? value * 1000 : value
}

function formatDate (time) {
  const date = new Date(time)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function getMessageRetentionDays (botOrId) {
  const bot = typeof botOrId === "object"
    ? botOrId
    : globalThis.Bot?.[getBotId(botOrId)]
  const days = Number(bot?.adapter?.config?.messageRetentionDays)
  return Number.isInteger(days) && days > 0 ? days : 0
}

function getRetentionCutoffName (retentionDays, now) {
  const today = new Date(now)
  return formatDate(new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - retentionDays + 1,
  ))
}

async function cleanupExpiredJsonlFiles (directory, retentionDays, now = Date.now()) {
  const currentDate = formatDate(now)
  if (cleanupTokenDate !== currentDate) {
    cleanupTokens.clear()
    cleanupTokenDate = currentDate
  }
  const token = `${currentDate}:${retentionDays}`
  if (cleanupTokens.get(directory) === token) return 0

  const cutoffName = getRetentionCutoffName(retentionDays, now)
  const entries = await fs.readdir(directory, { withFileTypes: true })
  let removed = 0

  for (const entry of entries) {
    if (!entry.isFile() || !/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(entry.name)) continue
    if (entry.name.slice(0, 10) >= cutoffName) continue
    await fs.unlink(path.join(directory, entry.name))
    imageIndexes.delete(directory)
    removed++
  }

  cleanupTokens.set(directory, token)
  return removed
}

function firstDefined (...values) {
  return values.find(value => value !== undefined && value !== null && value !== "")
}

function getRawUserId (raw) {
  return firstDefined(
    raw?.user_id,
    raw?.userid,
    raw?.sender?.user_id,
    raw?.sender?.userid,
    raw?.sender?.user_openid,
    raw?.author?.member_openid,
    raw?.author?.memberopenid,
    raw?.author?.id,
  )
}

function getRawGroupId (raw) {
  return firstDefined(raw?.group_id, raw?.groupid, raw?.group_openid, raw?.groupopenid)
}

function getConversation (record) {
  const scene = record.scene === "private" ? "private" : "group"
  if (scene === "private") {
    const userOpenId = firstDefined(record.user_openid, record.raw_user_id, getRawUserId(record.raw))
    return { scene, userOpenId: String(userOpenId || "") }
  }
  const groupOpenId = firstDefined(record.group_openid, record.raw_group_id, getRawGroupId(record.raw))
  return { scene, groupOpenId: String(groupOpenId || "") }
}

function getConversationDirectory (botId, conversation) {
  const botDirectory = path.join(messageStoreRoot, encodePathSegment(botId, "botId"), "messages")
  if (conversation.scene === "private")
    return path.join(botDirectory, "users", encodePathSegment(conversation.userOpenId, "userOpenId"))
  return path.join(botDirectory, "groups", encodePathSegment(conversation.groupOpenId, "groupOpenId"))
}

function normalizeRecord (botOrId, record) {
  const botId = getBotId(botOrId, record)
  const conversation = getConversation(record)
  const timeMs = getRecordTime(record)
  const time = Math.floor(timeMs / 1000)
  const indexes = record.raw ? getRawSceneIndexes(record.raw) : {}
  const type = record.type === "recall" ? "recall" : "message"
  const normalized = {
    version: JSONL_MESSAGE_RECORD_VERSION,
    type,
    direction: record.direction === "outgoing" ? "outgoing" : "incoming",
    scene: conversation.scene,
    self_id: botId,
    time,
    logged_at: new Date(timeMs).toISOString(),
    ...(record.message_id && !isReferenceMessageIndex(record.message_id)
      ? { message_id: String(record.message_id) }
      : {}),
    ...(record.msg_idx || indexes.msg_idx
      ? { msg_idx: String(record.msg_idx || indexes.msg_idx) }
      : {}),
    ...(record.ref_msg_idx || indexes.ref_msg_idx
      ? { ref_msg_idx: String(record.ref_msg_idx || indexes.ref_msg_idx) }
      : {}),
    ...(conversation.scene === "private"
      ? { user_openid: conversation.userOpenId }
      : { group_openid: conversation.groupOpenId }),
  }

  if (type === "message") {
    normalized.sender = sanitizeRawMessage(record.sender || {})
    normalized.message = sanitizeRawMessage(Array.isArray(record.message) ? record.message : [])
      .map(segment => {
        if (conversation.scene !== "group" || segment?.type !== "at") return segment
        const rawUserId = firstDefined(
          segment._raw_user_id,
          segment.user_openid,
          segment.user_id,
          segment.qq,
        )
        if (!rawUserId) return segment
        const stored = { ...segment, user_openid: String(rawUserId) }
        delete stored._raw_user_id
        delete stored.user_id
        delete stored.qq
        return stored
      })
    normalized.raw_message = String(record.raw_message || "")
    if (record.raw !== undefined) normalized.raw = sanitizeRawMessage(record.raw)
    if (record.raw_request !== undefined)
      normalized.raw_request = sanitizeRawMessage(record.raw_request)
    if (record.raw_response !== undefined)
      normalized.raw_response = sanitizeRawMessage(record.raw_response)
  }
  return normalized
}

function enqueueAppend (filePath, line, retentionDays, botId) {
  const directory = path.dirname(filePath)
  const now = Date.now()
  const previous = writeQueues.get(directory) || Promise.resolve()
  const current = previous
    .catch(() => {})
    .then(async () => {
      await fs.mkdir(directory, { recursive: true })
      if (retentionDays > 0) {
        try {
          const removed = await cleanupExpiredJsonlFiles(directory, retentionDays, now)
          if (removed > 0) globalThis.Bot?.makeLog?.("info", [
            `QQBot 已清理过期 JSONL 消息记录，共 ${removed} 个文件`,
            `retentionDays=${retentionDays}`,
          ], botId)
        } catch (err) {
          globalThis.Bot?.makeLog?.("error", [
            "QQBot 过期 JSONL 消息记录清理失败",
            directory,
            err,
          ], botId)
        }
        if (path.basename(filePath, ".jsonl") < getRetentionCutoffName(retentionDays, now)) return
      }
      await fs.appendFile(filePath, line, "utf8")
    })
  writeQueues.set(directory, current)
  return current.finally(() => {
    if (writeQueues.get(directory) === current) writeQueues.delete(directory)
  })
}

/** 按 bot、会话原始 OpenID 与本地日期追加一条 JSONL 消息记录。 */
export async function saveMsgRecord (botOrId, record) {
  let normalized
  try {
    normalized = normalizeRecord(botOrId, record || {})
    const conversation = getConversation(normalized)
    const directory = getConversationDirectory(normalized.self_id, conversation)
    const filePath = path.join(directory, `${formatDate(normalized.time * 1000)}.jsonl`)
    await enqueueAppend(
      filePath,
      `${JSON.stringify(normalized)}\n`,
      getMessageRetentionDays(botOrId),
      normalized.self_id,
    )
    if (normalized.type === "recall" || normalized.message?.some(segment => segment?.type === "image"))
      imageIndexes.delete(directory)
    return true
  } catch (err) {
    globalThis.Bot?.makeLog?.("error", ["QQBot JSONL 消息记录写入失败", normalized || record, err])
    return false
  }
}

async function listJsonlFiles (directory, recursive) {
  let entries
  try {
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch (err) {
    if (err?.code === "ENOENT") return []
    throw err
  }

  const files = []
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(entryPath)
    else if (recursive && entry.isDirectory()) files.push(...await listJsonlFiles(entryPath, true))
  }
  return files
}

function getSearchDirectory (botOrId, scope = {}) {
  const botId = getBotId(botOrId)
  const base = path.join(messageStoreRoot, encodePathSegment(botId, "botId"), "messages")
  if (scope.groupOpenId)
    return {
      directory: path.join(base, "groups", encodePathSegment(scope.groupOpenId, "groupOpenId")),
      recursive: false,
    }
  if (scope.userOpenId)
    return {
      directory: path.join(base, "users", encodePathSegment(scope.userOpenId, "userOpenId")),
      recursive: false,
    }
  if (scope.scene === "group") return { directory: path.join(base, "groups"), recursive: true }
  if (scope.scene === "private") return { directory: path.join(base, "users"), recursive: true }
  return { directory: base, recursive: true }
}

async function* readStoredRecords (search, strict = false) {
  const files = await listJsonlFiles(search.directory, search.recursive)
  files.sort((left, right) => {
    const byDate = path.basename(right).localeCompare(path.basename(left))
    return byDate || right.localeCompare(left)
  })

  for (const filePath of files) {
    let content
    try {
      content = await fs.readFile(filePath, "utf8")
    } catch (err) {
      globalThis.Bot?.makeLog?.("error", ["QQBot JSONL 消息记录读取失败", filePath, err])
      if (strict) throw err
      continue
    }
    const lines = content.split(/\r?\n/)
    for (let index = lines.length - 1; index >= 0; index--) {
      if (!lines[index]) continue
      let record
      try {
        record = JSON.parse(lines[index])
      } catch (err) {
        globalThis.Bot?.makeLog?.("warn", ["QQBot JSONL 消息记录存在无效行", filePath, index + 1, err])
        continue
      }
      yield record
    }
  }
}

async function findStoredRecord (botOrId, field, value, scope) {
  const search = getSearchDirectory(botOrId, scope)
  for await (const record of readStoredRecords(search)) {
    if (String(record?.[field] || "") !== String(value)) continue
    return record.type === "recall" ? RECALLED : record
  }
  return null
}

function getRecordScope (record) {
  if (record.group_openid) return { groupOpenId: record.group_openid }
  if (record.user_openid) return { userOpenId: record.user_openid }
}

/** 按原始会话 OpenID 懒加载，同会话并发查询共享一次扫描。没有精确范围时禁止全局查图。 */
function imageScope (scope) {
  if (Boolean(scope?.groupOpenId) === Boolean(scope?.userOpenId)) return
  const openId = scope.groupOpenId || scope.userOpenId
  if (typeof openId !== "string" || !openId.trim() || openId === "." || openId === "..") return
  return (scope.groupOpenId ? "group:" : "private:") + openId
}

function imageService (botOrId) {
  const bot = typeof botOrId === "object" ? botOrId : globalThis.Bot?.[botOrId]
  return bot?.sdk?.imageService
}

async function getImageIndex (botOrId, scope) {
  if (!imageScope(scope)) return
  const search = getSearchDirectory(botOrId, scope)
  const { directory } = search
  const task = imageIndexes.get(directory) || buildImageHistory(
    readStoredRecords(search, true), getBotId(botOrId), scope,
  )
  imageIndexes.delete(directory)
  imageIndexes.set(directory, task)
  if (imageIndexes.size > MAX_IMAGE_CONVERSATIONS) imageIndexes.delete(imageIndexes.keys().next().value)
  try {
    const resolve = await task
    if (imageIndexes.get(directory) === task) return resolve
  } catch {
    if (imageIndexes.get(directory) === task) imageIndexes.delete(directory)
    globalThis.Bot?.makeLog?.("warn", "QQBot 图片历史索引读取失败，保留原地址", getBotId(botOrId))
  }
}

export async function resolveImageUrl (botOrId, url, scope) {
  const key = imageScope(scope)
  if (!key) return url
  const live = imageService(botOrId)?.withLatestKey(url, key)
  if (live) return live
  const info = parseImageUrl(url)
  if (!info) return url
  const resolve = await getImageIndex(botOrId, scope)
  return resolve?.(url, info) || url
}

export async function resolveMessageImages (botOrId, message, scope, since = 0, preferred) {
  if (!Array.isArray(message)) return message
  const unmatched = []
  function applyUrl (image, url) {
    if (url === image.url) return
    if (image.file === image.url) image.file = url
    image.url = url
    image.imageInfo = parseImageUrl(url)
  }
  const key = imageScope(scope)
  const service = key && imageService(botOrId)
  const result = mapMessageImages(message, image => {
    if (image.imageSource === "inline" || image.imageinfo != null) return
    const url = service?.withLatestKey(image.url, key) || preferred?.(image.imageInfo)
    if (url) applyUrl(image, url)
    else unmatched.push(image)
  })
  if (!unmatched.length) return result
  const resolve = await getImageIndex(botOrId, scope)
  if (resolve) {
    for (const image of unmatched) applyUrl(image, resolve(image.url, image.imageInfo, since))
  }
  return result
}

async function restoreMessage (botOrId, record, preferred) {
  const bot = typeof botOrId === "object" ? botOrId : globalThis.Bot?.[botOrId]
  const data = await adaptMessageRecord(bot?.adapter, bot || botOrId, record)
  if (data && record.direction === "incoming")
    data.message = await resolveMessageImages(botOrId, data.message, getRecordScope(record), record.time, preferred)
  return data
}

async function adaptStoredRecord (botOrId, record, preferred) {
  if (!record || record === RECALLED) return null
  const data = await restoreMessage(botOrId, record, preferred)
  if (!data || !record.ref_msg_idx) return data

  const replyRecord = await findStoredRecord(
    botOrId,
    "msg_idx",
    record.ref_msg_idx,
    getRecordScope(record),
  )
  if (!replyRecord || replyRecord === RECALLED) return data
  const bot = typeof botOrId === "object" ? botOrId : globalThis.Bot?.[botOrId]
  const reply = await adaptMessageRecord(bot?.adapter, bot || botOrId, replyRecord)
  data.source = {
    user_id: reply.user_id,
    time: reply.time,
    seq: reply.message_id,
    rand: 1,
    message: reply.raw_message,
  }
  // 引用可能在实际调用前被撤回，或收到同一张图片的新地址。
  data.getReply = () => getRecordByMsgIdx(botOrId, record.ref_msg_idx, getRecordScope(record))
  return data
}

/** 已撤回与本地未命中需要区分，只有未命中时才允许使用事件里的引用预览。 */
export async function getReplyContext (botOrId, msgIdx, scope, preferred) {
  const record = await findStoredRecord(botOrId, "msg_idx", msgIdx, scope)
  if (record === RECALLED) return { recalled: true }
  return { message: await adaptStoredRecord(botOrId, record, preferred) }
}

export async function getRecordByMsgIdx (botOrId, msgIdx, scope, preferred) {
  if (!msgIdx) return null
  const context = await getReplyContext(botOrId, msgIdx, scope, preferred)
  return context.message || null
}

export async function getRecordByMsgId (botOrId, messageId, scope) {
  if (!messageId || isReferenceMessageIndex(messageId)) return null
  return adaptStoredRecord(botOrId, await findStoredRecord(botOrId, "message_id", messageId, scope))
}

/** 撤回时追加标记，不改写或物理删除已经持久化的消息行。 */
export async function markMsgRecordRecalled (botOrId, messageId, scope) {
  if (!messageId || isReferenceMessageIndex(messageId)) return false
  const record = await findStoredRecord(botOrId, "message_id", messageId, scope)
  if (!record || record === RECALLED) return false
  const saved = await saveMsgRecord(botOrId, {
    type: "recall",
    direction: record.direction,
    scene: record.scene,
    self_id: record.self_id,
    message_id: record.message_id,
    msg_idx: record.msg_idx,
    group_openid: record.group_openid,
    user_openid: record.user_openid,
    time: Date.now(),
  })
  if (saved) imageService(botOrId)?.forget(imageScope(getRecordScope(record)), messageId)
  return saved
}

/** 兼容旧内部调用名称；实际行为是追加撤回标记。 */
export const deleteMsgRecord = markMsgRecordRecalled

/** 从群消息事件的 message_scene.ext 中解析本条消息与被引用消息的索引。 */
export function parseSceneExt (event) {
  return getRawSceneIndexes(event)
}

/** 将 msg_elements 的 markdown 内容解析为消息段（图片/文本）。 */
export function parseElementContent (content) {
  const message = []
  if (typeof content !== "string" || !content) return message
  const regex = /!\[[^\]]*\]\(([^)]*)\)/g
  let last = 0
  let match
  while ((match = regex.exec(content))) {
    if (match.index > last) message.push({ type: "text", text: content.slice(last, match.index) })
    message.push({ type: "image", url: match[1], file: match[1] })
    last = match.index + match[0].length
  }
  if (last < content.length) message.push({ type: "text", text: content.slice(last) })
  return message
}

function referenceAttachment (attachment) {
  const { type, url, raw_type, file_name, width, height, size, size_text, animated, imageInfo } = attachment
  if (!url) {
    const name = file_name || raw_type || "附件"
    return { type: "text", text: `[${raw_type || "附件"}：${name}${size_text ? `，大小：${size_text}` : ""}]` }
  }
  return {
    type: type === "audio" ? "record" : type,
    file: url,
    url,
    ...(file_name ? { name: file_name } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(size_text ? { size_text } : {}),
    ...(animated ? { animated } : {}),
    ...(imageInfo ? { imageInfo } : {}),
  }
}

// SDK 已拆好引用层级。只转换展示格式，不把快照中的索引当作真实消息 ID。
function referenceNodeMessage (node) {
  const message = parseElementContent(node.content)
  const images = new Set(message.filter(part => part.type === "image").map(part => part.url))
  for (const attachment of Array.isArray(node.attachments) ? node.attachments : []) {
    if (!attachment?.type) continue
    if (attachment.type === "image" && attachment.url) {
      if (images.has(attachment.url)) continue
      images.add(attachment.url)
    }
    message.push(referenceAttachment(attachment))
  }
  if (Array.isArray(node.children) && node.children.length) {
    const children = referenceNodes(node.children)
    if (children.data.length) message.push(children)
  }
  return message
}

function referenceNodes (nodes) {
  const data = nodes.filter(Boolean).map(node => ({
    nickname: node.sender_name || "匿名消息",
    message: referenceNodeMessage(node),
  })).filter(node => node.message.length)
  return { type: "node", data }
}

export function parseQuotedMessage (snapshot, refIndex) {
  const nodes = snapshot?.nodes
  if (!Array.isArray(nodes) || !nodes.length) return []
  const selected = nodes.some(node => node?.msg_idx)
    ? nodes.filter(node => node?.msg_idx === refIndex)
    : nodes.filter(Boolean)
  if (!selected.length) return []
  if (selected.length === 1) return referenceNodeMessage(selected[0])
  const group = referenceNodes(selected)
  return group.data.length ? [group] : []
}

/** 将 QQBot message_type=103 的引用预览还原成标准合并消息节点。 */
function parseReferenceForwardContent (content) {
  if (typeof content !== "string" || !content) return null
  const normalized = content.replace(/\r\n/g, "\n")
  const marker = normalized.match(/^[ \t]*\[消息类型\][ \t]*引用消息[ \t]*\n[ \t]*\[关联消息\][ \t]*\n/m)
  if (!marker) return null

  const related = normalized.slice((marker.index || 0) + marker[0].length)
  const sectionPattern = /^[ \t]*--- 第(\d+)条 ---[ \t]*$/gm
  const sections = [...related.matchAll(sectionPattern)]
  if (!sections.length) return null

  const nodes = []
  for (let index = 0; index < sections.length; index++) {
    const start = (sections[index].index || 0) + sections[index][0].length
    const end = sections[index + 1]?.index ?? related.length
    const lines = related.slice(start, end).split("\n").map(line => line.trim())
    const message = []
    const textLines = []
    let nickname = "匿名消息"

    for (const line of lines) {
      if (!line) continue
      const sender = line.match(/^\[发送者\][ \t]*(.*)$/)
      if (sender) {
        if (sender[1].trim()) nickname = sender[1].trim()
        continue
      }
      const attachment = line.match(/^\[附件(\d+)\][ \t]*(.*)$/)
      if (attachment) {
        const parsed = parseForwardAttachment(Number(attachment[1]), attachment[2])
        if (parsed) message.push(referenceAttachment(parsed))
        else textLines.push(line)
        continue
      }
      textLines.push(line.replace(/^\[消息内容\][ \t]?/, ""))
    }

    const text = textLines.join("\n").trim()
    if (text) message.unshift({ type: "text", text })
    if (message.length) nodes.push({ nickname, message })
  }

  if (!nodes.length) return null
  const title = normalized.slice(0, marker.index || 0).match(/^\[消息内容\][ \t]*(.+)$/m)?.[1]?.trim()
  return { type: "node", ...(title ? { title } : {}), data: nodes }
}

/** 将 msg_elements 的正文和附件统一解析为 Yunzai 消息段。 */
export function parseElementMessage (element, options = {}) {
  const referenceForward = options.parseReferenceForward === true
    ? parseReferenceForwardContent(element?.content)
    : null
  const message = referenceForward ? [referenceForward] : parseElementContent(element?.content)
  const imageUrls = new Set(message
    .filter(item => item?.type === "image")
    .map(item => item.url || item.file)
    .filter(Boolean))

  for (const attachment of Array.isArray(element?.attachments) ? element.attachments : []) {
    const url = attachment?.url
    if (!url || !/^image\//i.test(String(attachment.content_type || "").trim())) continue
    if (imageUrls.has(url)) continue
    imageUrls.add(url)
    message.push({
      type: "image",
      url,
      file: url,
      ...(attachment.filename ? { name: attachment.filename } : {}),
      ...(attachment.width !== undefined ? { width: attachment.width } : {}),
      ...(attachment.height !== undefined ? { height: attachment.height } : {}),
      ...(attachment.size !== undefined ? { size: attachment.size } : {}),
    })
  }
  return mapMessageImages(message)
}

/** 生成引用预览文本；纯图片附件使用可读占位符。 */
export function getElementBrief (element, message = parseElementMessage(element)) {
  if (typeof element?.content === "string" && element.content) return element.content
  return message.map(item => item?.type === "image" ? "[图片]" : item?.type === "node" ? "[合并转发]" : item?.text || "").join("")
}
