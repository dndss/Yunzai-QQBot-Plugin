import { AsyncLocalStorage } from "node:async_hooks"

const currentGroup = new AsyncLocalStorage()

// 让无参的 Bot 接口沿用触发事件的群。私聊和频道也要进入独立作用域，避免继承外层群。
export function emitEvent (name, data, openid = data._raw_group_id) {
  const group = openid && data.group_id && !String(data.group_id).startsWith("qg_")
    ? { bot: data.bot, id: data.group_id, openid, name: data.group_name }
    : undefined
  return currentGroup.run(group, () => Bot.em(name, data))
}

export function getCurrentGroup (bot, groupId) {
  const group = currentGroup.getStore()
  if (!group || group.bot !== bot) return
  if (groupId !== undefined && String(groupId) !== String(group.id) && groupId !== group.openid) return
  return group
}
