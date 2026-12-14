import { emitEvent, getCurrentGroup } from "./eventContext.js"
import { getGroupUin } from "./groupMap.js"
import { getAppid, getMappedUin } from "./uinMap.js"

function getComment (info) {
  if (info?.method === "admin_review_qa")
    return (info.review_qa_list || []).map(({ question, answer }) => `问：${question}\n答：${answer}`).join("\n")
  return info?.verify_message || ""
}

// 列表和网关事件共用相同的申请对象。审批只使用官方原始 ID，不能用映射号或 event_id 代替。
async function makeRequest (group, item) {
  const { bot, id, openid } = group
  const { member_openid: member, join_request_id: flag } = item
  if (!member || !flag) throw new Error("入群申请缺少申请人或申请 ID")

  const appid = getAppid(bot)
  const userId = await getMappedUin(appid, member) || member
  const time = Date.parse(item.apply_at)
  let submitted = false
  const request = {
    bot,
    self_id: bot.uin,
    post_type: "request",
    request_type: "group",
    sub_type: "add",
    group_id: id,
    _raw_group_id: openid,
    group_name: group.name || bot.gl.get(id)?.group_name || "",
    user_id: userId,
    _raw_user_id: member,
    nickname: item.username || "",
    time: Number.isFinite(time) ? Math.floor(time / 1000) : item.time,
    tips: item.risk_tips || "",
    comment: getComment(item.verify_info),
    flag,
    async approve (yes = true, reason = "", block = false) {
      if (submitted || typeof yes !== "boolean") return false
      const options = { op: yes ? "approve" : "decline", join_request_id: flag }
      if (!yes && reason) options.reject_reason = reason
      if (!yes && block === true) options.add_to_member_blacklist = true
      submitted = true
      try {
        await bot.sdk.approveGroupJoinRequest(openid, member, options)
        return true
      } catch (err) {
        submitted = false
        Bot.makeLog("error", ["入群申请审批失败", id, err?.code ?? err?.err_code ?? err?.name], bot.uin)
        return false
      }
    },
  }
  if (item.invited_by)
    request.inviter_id = await getMappedUin(appid, item.invited_by) || item.invited_by
  return request
}

export async function emitGroupJoinRequest (bot, event) {
  if (event.auto_approved) return
  const openid = event.group_openid || event.group_id
  if (!openid) throw new Error("入群申请缺少群 OpenID")
  const id = await getGroupUin(bot, openid) || openid
  const request = await makeRequest({ bot, id, openid }, event)
  emitEvent("request.group.add", request)
}

export async function getSystemMsg (bot, groupId) {
  const group = getCurrentGroup(bot, groupId)
  if (!group) return []

  const cursors = new Set()
  const requests = new Map()
  let cursor = ""
  do {
    if (cursors.has(cursor)) throw new Error("入群申请分页游标重复")
    cursors.add(cursor)
    const page = await bot.sdk.getGroupJoinRequests(group.openid, { limit: 50, ...(cursor && { cursor }) })
    if (!Array.isArray(page?.list) || typeof page.next_cursor !== "string")
      throw new Error("入群申请列表响应格式异常")
    for (const item of page.list)
      requests.set(item.join_request_id, item)
    cursor = page.next_cursor
  } while (cursor)
  return Promise.all(Array.from(requests.values(), item => makeRequest(group, item)))
}

export async function setGroupAddRequest (bot, flag, approve, reason, block) {
  if (!flag) return false
  const requests = await getSystemMsg(bot)
  const request = requests.find(item => item.flag === flag)
  return request ? request.approve(approve, reason, block) : false
}
