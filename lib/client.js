import { Bot as QQBot, ReceiverMode } from "qq-official-bot"
import { applyUinMapping, getAppid, getMappedUin } from "./uinMap.js"
import { getGroupUin } from "./groupMap.js"
import { makeMessage } from "./messageBuilder.js"
import { emitEvent } from "./eventContext.js"
import { getSystemMsg, emitGroupJoinRequest, setGroupAddRequest } from "./groupRequest.js"
import { getRecordByMsgId, resolveImageUrl } from "./messageStore.js"
import { makeStreamReplyPayload } from "./streamMessage.js"

export async function makeGroupMemberNotice (adapter, id, event) {
  const action = event.sub_type === "member.increase"
    ? "increase"
    : event.sub_type === "member.decrease"
      ? "decrease"
      : undefined
  if (!action) return false

  const rawGroupId = event.group_id
  const rawUserId = event.user_id
  if (!rawGroupId || !rawUserId) {
    Bot.makeLog("warn", ["群成员通知缺少必要字段", event], id)
    return false
  }

  const bot = Bot[id]
  const appid = getAppid(bot)
  const mappedGroupId = await getGroupUin(bot || id, rawGroupId)
  const mappedUserId = await getMappedUin(appid, rawUserId)
  const rawOperatorId = event.operator_id
  const mappedOperatorId = rawOperatorId && await getMappedUin(appid, rawOperatorId)
  const data = {
    raw: event,
    bot,
    self_id: id,
    post_type: "notice",
    notice_type: "group",
    sub_type: action,
    sdk_sub_type: event.sub_type,
    event_id: event.event_id,
    notice_id: event.notice_id || event.event_id,
    time: event.time,
    group_id: mappedGroupId || rawGroupId,
    _raw_group_id: rawGroupId,
    user_id: mappedUserId || rawUserId,
    _raw_user_id: rawUserId,
    sender: {
      user_id: mappedUserId || rawUserId,
      _raw_user_id: rawUserId,
    },
  }

  if (rawOperatorId) {
    data.operator_id = mappedOperatorId || rawOperatorId
    data._raw_operator_id = rawOperatorId
  }

  data.reply = msg => {
    const replyMsg = data.event_id
      ? [
          { type: "reply", id: `event_${data.event_id}` },
          ...(Array.isArray(msg) ? msg : [msg]),
        ]
      : msg
    return adapter.sendGroupMsg(
      {
        ...data,
        group_id: rawGroupId,
        user_id: rawUserId,
      },
      replyMsg,
    )
  }

  const actionText = action === "increase" ? "增加" : "减少"
  const operatorText = data.operator_id ? `${data.operator_id} => ` : ""
  Bot.makeLog(
    "info",
    `群成员${actionText}：${operatorText}${data.user_id}`,
    `${data.self_id} <= ${data.group_id}`,
    true,
  )
  emitEvent(`notice.group.${action}`, data)
  return data
}

export async function connectBot (adapter, token) {
  token = token.split(":")
  const id = token[0]
  const opts = {
    mode: ReceiverMode.WEBSOCKET,
    removeAt: false,
    ...adapter.config.bot,
    appid: token[1],
    token: token[2],
    secret: token[3],
    intents: [
      "GUILDS",
      "GUILD_MEMBERS",
      "GUILD_MESSAGE_REACTIONS",
      "DIRECT_MESSAGE",
      "INTERACTION",
      "MESSAGE_AUDIT",
    ],
  }
  if (+token[4]) opts.intents.push("GROUP_AND_C2C_EVENT", "GROUP_MEMBER")
  if (Number(token[5])) opts.intents.push("GUILD_MESSAGES")
  else opts.intents.push("PUBLIC_GUILD_MESSAGES")
  Bot[id] = {
    adapter,
    sdk: new QQBot(opts),
    login () {
      return this.sdk.start()
    },
    logout () {
      return this.sdk.stop()
    },
    uin: id,
    info: {
      id,
      ...opts,
      // ✅ 修正：将 this.uin 改为 id
      avatar: `https://q.qlogo.cn/g?b=qq&s=0&nk=${id}`,
    },
    get nickname () {
      return this.info.username
    },
    get avatar () {
      return this.info.avatar
    },
    version: {
      id: adapter.id,
      name: adapter.name,
      version: adapter.version,
    },
    stat: { start_time: Date.now() / 1000 },
    pickFriend: user_id => adapter.pickFriend(id, user_id),
    get pickUser () {
      return this.pickFriend
    },
    getFriendMap () {
      return adapter.getFriendMap(id)
    },
    fl: await adapter.getFriendMap(id),
    pickMember: (group_id, user_id) => adapter.pickMember(id, group_id, user_id),
    pickGroup: group_id => adapter.pickGroup(id, group_id),
    getSystemMsg: groupId => getSystemMsg(Bot[id], groupId),
    setGroupAddRequest: (flag, approve, reason, block) =>
      setGroupAddRequest(Bot[id], flag, approve, reason, block),
    getGroupInfo: (group_id, no_cache, add) =>
      adapter.pickGroup(id, group_id).getInfo(no_cache, add),
    get_group_info: (group_id, no_cache, add) =>
      adapter.pickGroup(id, group_id).getInfo(no_cache, add),
    getGroupMap () {
      return adapter.getGroupMap(id)
    },
    gl: await adapter.getGroupMap(id),
    gml: await adapter.getMemberMap(id),
    /** 从本地 JSONL 消息记录查询消息；撤回后由追加的标记使查询返回 false。 */
    getMsg: async message_id => await getRecordByMsgId(id, message_id) || false,
    getImageInfo: url => Bot[id].sdk.imageService.parseUrl(url),
    resolveImageUrl: (url, scope) => resolveImageUrl(Bot[id], url, scope),
    callback: {},
  }
  Bot[id].sdk.logger = {}
  for (const i of ["trace", "debug", "info", "mark", "warn", "error", "fatal"])
    Bot[id].sdk.logger[i] = (...args) => {
      if (
        args[0]?.startsWith?.("recv from") ||
        args[0]?.startsWith?.("[CLIENT]") ||
        args[0]?.includes?.("点击了消息按钮") ||
        [
          "[WebSocketReceiver] 服务端要求重连",
          "[WebSocketReceiver] 连接关闭：连接过期，请重连",
          "[WebSocketReceiver] 重连成功",
        ].includes(args[0]) ||
        /^\[WebSocketReceiver\] 连接断开，第\d+次重连\.\.\.$/.test(args[0])
      ) return
      return Bot.makeLog(i, args, id)
    }

  try {
    await Bot[id].login()
    Object.assign(Bot[id].info, await Bot[id].sdk.getSelfInfo())
  } catch (err) {
    Bot.makeLog("error", [`${adapter.name}(${adapter.id}) ${adapter.version} 连接失败`, err], id)
    return false
  }

  const makeCallback = async (id, event) => {
    const reply = event.reply.bind(event)
    event.reply = async (...args) => {
      try {
        return await reply(...args)
      } catch (err) {
        Bot.makeLog("debug", ["回复按钮点击事件错误", err], id)
      }
    }

    const data = {
      raw: event,
      bot: Bot[id],
      self_id: id,
      post_type: "message",
      message_id: event.event_id ? `event_${event.event_id}` : event.notice_id,
      _reply_received_at: Date.now(),
      message_type: event.notice_type,
      sub_type: "callback",
      get user_id () {
        return this.sender.user_id
      },
      sender: { user_id: event.operator_id, _raw_user_id: event.operator_id },
      message: [],
      raw_message: "",
    }

    // 按钮缓存里的群号仅用于原有回复逻辑，不能据此跨群查申请。
    const triggerGroup = event.notice_type === "group" ? event.group_openid || event.group_id || null : null
    const callback = data.bot.callback[event.data?.resolved?.button_id]
    if (callback) {
      if (!event.group_id && callback.group_id) event.group_id = callback.group_id
      if (callback.message_id.length) {
        for (const id of callback.message_id) data.message.push({ type: "reply", id })
        data.raw_message += `[回复：${callback.message_id}]`
      }
      data.message.push({ type: "text", text: callback.message })
      data.raw_message += callback.message
    } else {
      if (event.data?.resolved?.button_id) {
        data.message.push({ type: "reply", id: event.data?.resolved?.button_id })
        data.raw_message += `[回复：${event.data?.resolved?.button_id}]`
      }
      if (event.data?.resolved?.button_data) {
        data.message.push({ type: "text", text: event.data?.resolved?.button_data })
        data.raw_message += event.data?.resolved?.button_data
      } else {
        event.reply(1)
      }
    }
    event.reply(0)

    // 用户 UIN 映射：将 operator_id(openid) 解析为真实 QQ 号
    if (event.operator_id && data.message_type !== "guild") {
      data._raw_user_id = event.operator_id
      await applyUinMapping(data, event.operator_id)
    }

    switch (data.message_type) {
      case "friend":
        data.message_type = "private"
        Bot.makeLog("info", [`好友按钮点击事件：[${data.user_id}] [${event.data?.resolved?.button_id}] ${data.raw_message}`], data.self_id)

        data.reply = msg => adapter.sendFriendMsg({ ...data, user_id: event.operator_id }, msg)
        data.streamReply = (payload, options) => adapter.sendFriendStreamMsg(
          { ...data, user_id: event.operator_id },
          makeStreamReplyPayload(payload, { ...data, event_id: event.event_id }),
          options,
        )
        adapter.setFriendMap(data)
        break
      case "group": {
        const callbackGroupOpenid = event.group_openid || event.group_id
        data.group_id = callbackGroupOpenid
        data._raw_group_id = callbackGroupOpenid
        // 群映射：将 group_openid 解析为真实群号
        const callbackRealGroupUin = await getGroupUin(data.bot || data.self_id, callbackGroupOpenid)
        if (callbackRealGroupUin) {
          data.group_id = callbackRealGroupUin
        }
        Bot.makeLog(
          "info",
          [`群按钮点击事件：[${data.group_id}, ${data.user_id}] [${event.data?.resolved?.button_id}] ${data.raw_message}`],
          data.self_id,
        )

        data.reply = msg => adapter.sendGroupMsg({ ...data, group_id: callbackGroupOpenid, user_id: event.operator_id }, msg)
        adapter.setGroupMap(data)
        break
      }
      case "guild": {
        data.message_type = "group"
        if (!event.guild_id && callback?.group_id?.startsWith?.("qg_")) {
          const [guild_id, channel_id] = callback.group_id.replace(/^qg_/, "").split("-")
          event.guild_id = guild_id
          event.channel_id = channel_id
        }
        data.group_id = `qg_${event.guild_id}-${event.channel_id}`
        data.sender = {
          ...data.bot.fl.get(`qg_${event.operator_id}`),
          user_id: `qg_${event.operator_id}`,
          src_guild_id: event.guild_id,
          src_channel_id: event.channel_id,
        }
        Bot.makeLog(
          "info",
          [`频道按钮点击事件：[${data.group_id}, ${data.user_id}] [${event.data?.resolved?.button_id}] ${data.raw_message}`],
          data.self_id,
        )

        data.reply = msg => adapter.sendGuildMsg({ ...data, guild_id: event.guild_id, channel_id: event.channel_id }, msg)
        adapter.setFriendMap(data)
        adapter.setGroupMap(data)
        break
      }
      default:
        Bot.makeLog("warn", ["未知按钮点击事件", event], data.self_id)
    }

    emitEvent(`${data.post_type}.${data.message_type}.${data.sub_type}`, data, triggerGroup)
  }

  const makeNotice = async (id, event) => {
    const data = {
      raw: event,
      bot: Bot[id],
      self_id: id,
      post_type: event.post_type,
      notice_type: event.notice_type,
      sub_type: event.sub_type,
      notice_id: event.notice_id,
    }

    switch (data.sub_type) {
      case "join_request":
        return emitGroupJoinRequest(data.bot, event)
      case "action":
        return makeCallback(id, event)
      case "increase":
      case "decrease":
      case "update":
      case "member.increase":
      case "member.decrease":
        return makeGroupMemberNotice(adapter, id, event)
      case "member.update":
        break
      default:
        Bot.makeLog("warn", ["未知通知", event], id)
        return
    }

    //Bot.em(`${data.post_type}.${data.notice_type}.${data.sub_type}`, data)
  }

  // ✅ 精准监听：避开 message.audit.pass/reject（它们无 .message 数组）
  for (const eventName of ["message.private", "message.group", "message.guild"])
    Bot[id].sdk.on(eventName, async event => {
      try {
        await makeMessage(adapter, id, event)
      } catch (err) {
        Bot.makeLog("error", ["处理消息事件失败", eventName, err], id)
      }
    })
  Bot[id].sdk.on("notice", event => {
    void makeNotice(id, event).catch(err =>
      Bot.makeLog("error", ["处理通知事件失败", event.sub_type === "join_request" ? event.sub_type : event, err], id),
    )
  })

  Bot.makeLog("mark", `${adapter.name}(${adapter.id}) ${adapter.version} ${Bot[id].nickname} 已连接`, id)
  Bot.em(`connect.${id}`, { self_id: id })
  return true
}
