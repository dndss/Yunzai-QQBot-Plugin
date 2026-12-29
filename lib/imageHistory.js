import { ImageService, parseImageUrl } from "qq-official-bot"

/** 仅更新运行时消息段。保留原始快照、文件路径、二进制 file 等发送输入。 */
export function mapMessageImages (message, visit) {
  return message.map(segment => {
    if (segment?.type === "node" && Array.isArray(segment.data))
      return {
        ...segment,
        data: segment.data.map(node => Array.isArray(node?.message)
          ? { ...node, message: mapMessageImages(node.message, visit) }
          : node),
      }
    if (segment?.type !== "image") return segment
    const url = segment.url || segment.file
    const imageInfo = typeof url === "string" && parseImageUrl(url)
    if (!imageInfo) return segment
    const image = { ...segment, file: segment.file || url, url, imageInfo }
    visit?.(image)
    return image
  })
}

function contentKey (info) {
  if (info.sha1 && info.size)
    return [info.mediaAppId, info.spec, info.size, info.sha1].join(":")
}

/** 引用事件只为本次 getReply 提供完整地址，不能写入其他消息的候选索引。 */
export function replyImageLookup (element) {
  if (!Array.isArray(element?.attachments)) return
  const files = new Map()
  const contents = new Map()
  const fileKey = info => [info.mediaAppId, info.spec, info.fileId].join(":")
  for (const attachment of element.attachments) {
    if (!/^image\//i.test(attachment?.content_type || "")) continue
    const info = parseImageUrl(attachment.url)
    if (!info) continue
    files.set(fileKey(info), attachment.url)
    const key = contentKey(info)
    if (key) contents.set(key, attachment.url)
  }
  if (!files.size) return
  return info => files.get(fileKey(info)) || contents.get(contentKey(info))
}

/** 只从本账号、当前会话收到的顶层普通图片建立索引。转发和引用只做查询。 */
export async function buildImageHistory (records, botId, scope) {
  const group = Boolean(scope.groupOpenId)
  const openId = group ? scope.groupOpenId : scope.userOpenId
  const scopeKey = JSON.stringify([botId, group ? "group" : "private", openId])
  const recalled = new Set()
  const images = []
  for await (const record of records) {
    if (record?.self_id !== botId || !record.message_id) continue
    if (record.scene !== (group ? "group" : "private")) continue
    if ((group ? record.group_openid : record.user_openid) !== openId) continue
    if (record.type === "recall") {
      recalled.add(record.message_id)
      continue
    }
    if (record.type !== "message" || record.direction !== "incoming" || !Array.isArray(record.message)) continue
    for (const segment of record.message) {
      if (segment?.type !== "image" || typeof segment.url !== "string") continue
      // 旧版记录可重新解析。内联标签和伪造的 imageInfo 字符串均不能提供候选地址。
      if (segment.imageSource === "inline" || segment.imageinfo != null) continue
      if (segment.imageInfo != null) {
        if (typeof segment.imageInfo !== "object" || typeof segment.imageInfo.fileId !== "string") continue
      } else if (/<image[,>]/i.test(record.raw?.content || "")) continue
      images.push({ url: segment.url, source: record.message_id, time: record.time })
    }
  }

  // 索引生命周期和这批 JSONL 一致，不能继承账号上一次会话里的凭证或已撤回地址。
  const files = new ImageService()
  const byContent = new Map()
  const times = new Map()
  // 日志倒序读取，先恢复写入顺序，再按消息时间稳定排序。
  for (const image of images.reverse().sort((a, b) => a.time - b.time)) {
    if (recalled.has(image.source)) continue
    const info = files.observe(image.url, scopeKey, image.source, { history: true })
    if (!info) continue
    times.set(image.url, image.time)
    const key = contentKey(info)
    if (key) byContent.set(key, image)
  }
  return (url, info, since = 0) => {
    const sameFile = files.resolveUrl(url, scopeKey)
    const minimum = Math.max(since, times.get(url) || 0)
    if (sameFile !== url && times.get(sameFile) >= minimum) return sameFile
    const sameContent = byContent.get(contentKey(info))
    return sameContent?.time >= minimum ? sameContent.url : url
  }
}
