# QQBot-Plugin

> 基于 [Yunzai-QQBot-Plugin](https://github.com/TimeRainStarSky/Yunzai-QQBot-Plugin) 拆分二改的 QQ 官方 Bot 适配器插件。

## 项目说明

本插件用于让 Yunzai 接入 QQ 官方 Bot 能力，将 QQBot 的私聊、群聊、频道事件转换为 Yunzai 可处理的事件，并把 Yunzai 的消息段转换为 QQBot 可发送的消息格式。

- 原作者：时雨
- 原项目：https://github.com/TimeRainStarSky/Yunzai-QQBot-Plugin
- 当前版本：在原项目基础上进行模块拆分、结构调整与功能补充
- `wiki.md`：整理了按钮、Markdown 等 QQBot 消息组件用法

> 感谢原作者的开源贡献。本项目为二改拆分版本，遇到与原版差异时请以当前项目代码为准。

## 功能简介

- 接入 QQ 官方 Bot 私聊、群聊、频道消息事件
- 支持 Yunzai 常用消息段到 QQBot 消息的转换
- 支持文本、图片、Markdown、按钮等消息发送
- 支持 C2C 私聊文本与 Markdown 流式发送
- 支持 `openid` 与真实 QQ 号的绑定映射
- 支持 QQBot 群 `openid` 与真实群号的绑定映射
- 支持从群消息事件中提取成员名称与身份信息
- 支持扫码登录添加 QQBot 配置
- 支持频道、群聊、私聊的基础撤回与发送能力

## 环境要求

- 已安装并可正常运行 Yunzai / TRSS-Yunzai
- Node.js 环境需满足当前 Yunzai 运行要求
- Redis 需正常可用，用户与群映射会写入 Redis
- QQ 官方 Bot 需要已在 QQ 开放平台创建并具备对应事件权限

## 安装教程 

插件使用的 `qq-official-bot` SDK为fork二改 并通过 pnpm 本地链接加载。进入插件目录后安装依赖 详情请查看lib\modules\qq-official-bot下的README.md
```bash
git clone --depth 1 https://github.com/dndss/Yunzai-QQBot-Plugin ./plugins/QQBot-Plugin
cd plugins/QQBot-Plugin
pnpm install
```



如果 `sharp` 安装失败，请根据当前系统环境检查 Node.js 版本、网络源、编译环境或预编译包下载情况。

## 配置文件

配置文件位于：

```text
Yunzai/config/QQBot.yaml
```

首次启动后会自动生成默认配置，默认配置大致如下：

```yaml
tips:
  - 欢迎使用 TRSS-Yunzai QQBot Plugin ! 作者：时雨🌌星空
  - 参考：https://github.com/TimeRainStarSky/Yunzai-QQBot-Plugin
permission: master
toBotUpload: true
hideGuildRecall: false
imageLength: 10
markdownImage: false
forceVerifyImageResource: false
messageRetentionDays: 7
bot:
  maxRetry: 10
  timeout: 30000
token: []
```

### 配置项说明

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `permission` | `master` | 管理指令权限 |
| `toBotUpload` | `true` | 语音是否优先通过其他 Bot 上传；Markdown 图片始终使用当前 QQBot 的官方素材接口 |
| `hideGuildRecall` | `false` | 频道撤回时是否隐藏相关提示 |
| `imageLength` | `10` | 图片压缩阈值，单位 MiB（`1024 * 1024` 字节）；超过阈值时尝试压缩，未超过时保留原图 |
| `markdownImage` | `false` | 是否将群聊和 C2C 私聊中的普通图片消息段上传为官方素材并转换成 Markdown 图片；默认仍以原生图片发送 |
| `forceVerifyImageResource` | `false` | 是否为群聊和 C2C 私聊 Markdown 开启图片资源转存校验。开启后，图片转存失败会中断发送并记录错误，不自动重试。频道消息不受影响 |
| `messageRetentionDays` | `7` | 群聊和 C2C 私聊的 JSONL 聊天记录保留天数。设置为 `0` 时永久保留，不自动删除 |
| `bot.maxRetry` | `10` | QQBot 请求最大重试次数 |
| `bot.timeout` | `30000` | QQBot 其他接口的请求超时时间，单位毫秒；普通消息发送不使用此超时 |

普通消息发送取消单次请求超时，已有的 `messageTimeout` 配置不再使用。
携带 `msg_id` 的消息收到 `40054005` 时，内置 SDK 会从当前序号继续递增重试，最多到 `5`；
仍然冲突时将最后一次 `40054005` 抛给适配器，由适配器移除被动凭据并尝试一次主动发送；SDK 不转主动。
被动发送从原消息时间计算 5 分钟截止时间，请求在这期间持续等待；
到期后取消被动请求，只尝试一次主动发送，主动发送失败后丢弃。
腾讯返回 `304103`、`40034005`（消息 ID 过期）、`40034026`（事件 ID 过期）、
`40034027`（事件不支持回复）、`40034128`（被动回复时间或次数超限）或 SDK 最终抛出的 `40054005` 时，即使未到本地截止时间，
也会移除被动回复凭据、保留已有引用索引，并只尝试一次主动发送；失败后记录两次错误并丢弃。
错误码依据官方[群聊发送](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)
和[单聊发送](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)文档；
主动发送仍受权限与频控限制。已经是主动发送的消息不会因上述错误再次重发。
其他提前返回的接口或网络失败仍直接记录错误并丢弃，不重试或提前转主动。
同一消息的 5 次被动回复上限仍保留，达到上限后直接尝试一次主动发送。
最终发送失败只打印一次 error 日志，错误详情使用 `err_code`、`message`、`trace_id` 三个字段。
被动发送和主动兜底均失败时，分别放在 `reply_failure`、`active_failure` 中；完整请求与错误堆栈记录在 debug 日志。

### Markdown 图片素材

设置 `markdownImage: true` 后，群聊和 C2C 私聊的 `segment.image(file)` 会使用当前
QQBot 的 `materialService.uploadImage()` 上传图片，将返回的 `qqbot-media://` 引用
写入 Markdown，不再通过其他 Bot 或 `Bot.fileToUrl()` 获取图床地址。
支持本地路径、Buffer、Base64 和可下载的 HTTP/HTTPS 图片 URL。

默认压缩阈值为 10 MiB，小图片保留原始内容；超过阈值时沿用现有压缩逻辑。
上传文件名、MIME 类型和宽高按压缩后的实际图片内容确定，仅支持 PNG、JPEG、GIF、WebP。
压缩后仍超过 SDK 的 10 MiB 上限、格式不支持或上传失败时，中断本次发送并抛出错误。

每次发送任务独立记录本次上传的素材，在所有消息及被动转主动发送结束后删除。
消息转换中途失败也会回收已上传素材；删除失败只记录错误，不改变消息发送结果。
官方发送时已转存图片副本，因此删除素材不影响已经发出的消息。
手动写入 Markdown 的公网图片地址和已有素材引用会保持原样，不会被自动上传或删除。
自动生成的素材引用仅供本次发送使用，聊天记录中的原始引用不能作为后续发送的可复用地址。

官方默认每个机器人最多 100 张素材；临时素材在发送结束前仍占用额度，额度不足时报错，
不会自动删除其他素材。该流程不改变频道、原生图片及私聊流式消息的发送方式。
平台规则参见[官方素材管理文档](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/material-management.html)。

素材生命周期测试不连接 QQ，也不加载真实账号配置：

```sh
node --experimental-test-module-mocks --test test/material.test.js
```

### URL 文件上传

群聊和私聊发送 `file` 消息段时，如果文件来源是 HTTP/HTTPS URL，插件会在调用
QQBot SDK 前将文件流式缓存到 `temp/QQBot/file-upload`，再以本地路径交给 SDK
分片上传。缓存文件会在该条消息发送成功或失败后立即删除；回复失败转主动发送时
会复用同一缓存文件。

普通文件的硬限制为 200 MiB（`200 * 1024 * 1024` 字节）：

- URL 提供有效 `Content-Length` 且超过限制时，不下载文件，直接返回“文件过大”。
- 无法提前确定大小时，下载过程中实时累计字节数；超过限制会立即中止并删除残片。
- 该处理仅应用于 `file` 消息段，不改变图片、视频和语音的现有发送逻辑。


## 添加 Bot 账号

### 方式一：扫码登录

推荐使用扫码方式自动写入配置：控制台发送
```text
#QQbot扫码登录
```

说明：

- 二维码有效期约 1 分钟
- 扫码成功后会自动写入 `QQBot.yaml`
- 配置写入后通常需要重启 Yunzai 生效

### 方式二：手动配置 Token

也可以手动编辑 `QQBot.yaml` 的 `token` 列表：

```yaml
token:
  - 机器人QQ号:appid:token:secret:群私聊事件开关:频道事件开关
```

示例：

```yaml
token:
  - 123456789:102000000:你的token:你的secret:1:0
```

字段说明：

| 位置 | 字段 | 说明 |
| --- | --- | --- |
| 第 1 段 | 机器人 QQ 号 | 当前 QQBot 对应的机器人 QQ 号 |
| 第 2 段 | `appid` | QQ 开放平台应用 AppID |
| 第 3 段 | `token` | QQBot Token |
| 第 4 段 | `secret` | QQBot Secret |
| 第 5 段 | 群私聊事件开关 | `1` 启用群聊/私聊事件，`0` 不启用 |
| 第 6 段 | 频道事件开关 | `0` 使用公开频道事件，`1` 使用私域频道事件 |

第 5 段启用后主要处理：

- `GROUP_AT_MESSAGE_CREATE`
- `GROUP_MESSAGE_CREATE`
- `C2C_MESSAGE_CREATE`

第 6 段说明：

- `0`：使用公开频道 `PUBLIC_GUILD_MESSAGES`
- `1`：使用私域频道 `GUILD_MESSAGES`

## 常用命令

| 命令 | 权限 | 使用场景 |
| --- | --- | --- |
| `#QQbot扫码登录` | `master` | 扫码授权并自动写入 Bot 配置 |
| `#QQ绑定` | QQBot 私聊/群聊用户 | 查看 QQ 号绑定提示 |
| `#QQ绑定123456789` | QQBot 私聊/群聊用户 | 将当前 QQBot `openid` 绑定到真实 QQ 号 |
| `#QQ绑定@某人 123456789` | `master` | 校验被 @ 用户头像后代为绑定 |
| `#QQ强制绑定@某人 123456789` | `master` | 跳过头像校验，直接为被 @ 用户绑定 |
| `#QQ绑定openid <openid> 123456789` | `master` | 校验指定 `openid` 的头像后直接绑定 |
| `#QQ强制绑定openid <openid> 123456789` | `master` | 跳过头像校验，直接绑定指定 `openid` |
| `#群绑定` | `master`、群主或群管理员 | 查看当前群绑定状态或绑定提示 |
| `#群绑定123456789` | `master`、群主或群管理员 | 将当前 QQBot 群 `openid` 绑定到真实群号 |

## 绑定说明

QQ 官方 Bot 事件中通常拿到的是 `openid`，不是传统 QQ 号或群号。为了兼容依赖真实 QQ 号/群号的 Yunzai 插件，本插件提供了绑定映射能力。

### 用户绑定

用户在 QQBot 私聊或群聊中发送：

```text
#QQ绑定123456789
```

插件会通过头像 MD5 对比校验当前 `openid` 与真实 QQ 号是否一致，校验通过后写入映射。

群聊中，已完成自身 QQ 绑定的 `master` 可以代其他用户绑定：

```text
#QQ绑定@某人 123456789
```

普通代绑定会校验被 @ 用户头像。头像无法匹配时，`master` 可以明确使用强制命令：

```text
#QQ强制绑定@某人 123456789
```

强制代绑定会跳过头像校验，请确认 QQ 号和被 @ 用户无误后再使用。每次只能指定一名用户。

无法 @ 到目标用户，但已经从日志等位置取得其 `openid` 时，可以直接指定 32 位 `openid`：

```text
#QQ绑定openid A1B2C3D4E5F60718293A4B5C6D7E8F90 123456789
```

普通 OPENID 绑定仍会校验目标头像。需要跳过头像校验时使用：

```text
#QQ强制绑定openid A1B2C3D4E5F60718293A4B5C6D7E8F90 123456789
```

这两条命令仅限 `master` 使用，同时支持 QQBot 私聊和群聊。

### 群绑定

群内 `master`、群主或群管理员发送：

```text
#群绑定123456789
```

绑定成功后，当前 QQBot 群 `openid` 会映射为真实群号。

群主和群管理员根据当前群消息中的角色识别，无需先完成个人 QQ 绑定；也可发送 `#群绑定` 查看状态，或再次发送绑定命令更换群号。普通成员无权操作。

## 群成员信息

QQ 官方当前不提供单个群成员详情查询接口，插件直接使用群消息事件中的 `author` 字段：

- `author.username` 封装为 `sender.nickname`
- `author.member_nickname` 封装为 `sender.card`，并用于群成员缓存及历史消息查询
- `author.member_role` 同步为 `role`、`member_role`、`is_owner` 和 `is_admin`
- `author.bot` 和 `author.union_openid` 直接保留到 `sender`

好友私聊消息的 `sender.nickname` 同样取自该条事件的 `author.username`。

插件内置经过验证的维护版 `qq-official-bot` SDK 运行快照，不再从远程仓库安装 SDK 本体。

### 群聊和好友戳一戳

群聊和好友私聊中，QQ 官方的 `message_type: 104` 表示戳一戳。插件读取 SDK 保留的
`raw_message_type`，即使缺少 `nudge` 也会派发一次戳一戳通知。其他类型不会因提示文字或
`nudge` 字段触发戳一戳。

- 群聊触发 `notice.group.poke`，保留群号映射、群名片 `e.sender.card` 和群内回复 `e.reply()`。
- 好友私聊触发 `notice.friend.poke`，可用 `e.reply()` 或 `e.streamReply()` 回复。
- `e.operator_id` 和 `e.user_id` 是发起人的已绑定 QQ 号，未绑定时使用 OpenID。
- 好友私聊中，`e.target_id` 为 `e.self_id`。群聊中通过 `nudge.to.is_you` 判断目标是否为当前机器人。
  群内其他目标使用已绑定的 QQ 号或原始 OpenID。缺少目标信息时默认戳当前机器人。
  原始类型见 `e.raw.raw_message_type`，双方原始信息见 `e.raw.nudge`。

### 踢出群成员

```js
const group = Bot[e.self_id].pickGroup(e.group_id)
await group.kickMember(user_id) // 成功返回 true
await group.kickMember([user_id_1, user_id_2]) // 单次最多 20 人
await group.pickMember(user_id).kick()
```

沿用 Yunzai 框架的 `group.kickMember(id, false)` 和 `member.kick()` 接口，
自动复用群号、QQ 号到 OpenID 的映射，优先使用缓存中的原始 OpenID。
空列表、超过 20 人或非法成员参数会报错，不自动拆批或重试；官方请求错误直接抛出。
群主和机器人 WEB 管理端都需要开启“移除群成员”开关，接口限频为 30 QPM。

`member.getInfo()` 只返回已有的群成员缓存；没有缓存就返回 `undefined`，
由调用方按自身逻辑处理信息缺失，不新增群成员查询，也不默认授予或推断身份。
使用真实群号、QQ 号时，需要配置对应的映射；直接传入 OpenID 时无需映射。
本次接口不支持拉黑，`kickMember(id, true)` / `member.kick(true)` 会在请求前明确报错。


### 入群申请

普通群内调用 `await e.bot.getSystemMsg()` 实时分页读取当前群的待处理申请。
`e.group.getJoinRequests()` 和 `e.group.getSystemMsg()` 返回相同的数组。
私聊、频道、没有群上下文的任务、其他账号或指定其他群时返回 `[]`，不请求接口。
不会遍历群列表，也不会返回好友申请或邀请机器人入群的记录。查询失败会抛出错误。

每项包含 `group_id`、`user_id`、`nickname`、`comment`、`tips`、`flag` 等字段。
群和用户优先使用已绑定的号码，未绑定时保留 OpenID。
新申请会触发 `request.group.add`，已自动通过的事件会跳过。

插件确认操作者权限后，可调用 `await request.approve(true)` 同意或
`await request.approve(false, reason, block)` 拒绝。成功返回 `true`，审批失败返回 `false`。
也可以用 `await e.bot.setGroupAddRequest(flag, approve, reason, block)` 重新查询当前群并按申请 ID 处理。
机器人需要群管理员权限。适配器不自动审批，已安装的插件可自行监听申请事件并执行操作。
`comment` 可能包含验证消息或入群问答，请限制查看权限并检查插件的通知范围。

## 目录结构

```text
QQBot-Plugin
├── app
│   ├── bind.js        # 用户 QQ 号绑定命令
│   ├── groupBind.js   # 群号绑定命令
│   └── qrlogin.js     # 扫码登录命令
├── lib
│   ├── client.js      # QQBot 连接与事件转发
│   ├── config.js      # 配置加载与保存
│   ├── converter.js   # 消息段转换
│   ├── groupMap.js    # 群 openid 与真实群号映射
│   ├── modules
│   │   └── qq-official-bot  # 内置 QQBot SDK 运行产物
│   ├── qrlogin.js     # 扫码登录实现
│   ├── uinMap.js      # 用户 openid 与真实 QQ 号映射
│   └── utils.js       # 通用工具函数
├── index.js           # 适配器入口
├── package.json       # 依赖信息
├── README.md          # 项目说明
└── wiki.md            # 消息组件示例文档
```

## 消息组件

按钮、Markdown、Markdown + 按钮混合发送等示例请查看：

```text
wiki.md
```

常见写法示例：

```js
await e.reply(segment.button([
  { text: "确认", callback: "#确认" },
  { text: "取消", callback: "#取消" }
]))
```

### 私聊流式消息

私聊事件提供 `e.streamReply(payload, options?)`。插件会自动使用当前消息作为被动
回复凭据，但调用方仍需按 QQ 官方协议维护 `index` 和 `stream_msg_id`：

```js
const first = await e.streamReply({
  input_mode: "append",
  input_state: 1,
  index: 0,
  content_type: "markdown",
  content_raw: "正在生成回答",
  msg_seq: 1,
})

await e.streamReply({
  input_mode: "append",
  input_state: 10,
  index: 1,
  content_type: "markdown",
  content_raw: "，回答生成完毕。",
  stream_msg_id: first.id,
  msg_seq: 1,
})
```

也可以通过好友对象发送单个原始分片：

```js
await Bot[e.self_id].pickFriend(e.user_id).sendStreamMsg({
  input_state: 1,
  index: 0,
  content_type: "text",
  content_raw: "处理中",
  msg_id: e.message_id,
})
```

`sendStreamMsg()` 不会自动补充 `msg_id/event_id`；适合需要完全控制官方请求体的
场景。流式接口仅适用于 QQ C2C 私聊，不适用于频道私信。

## 聊天记录持久化

插件会将 QQ 群聊与 C2C 私聊的收发消息按天追加为 JSONL 文件：

```text
data/bots/<botId>/messages/groups/<groupOpenId>/2026-08-26.jsonl
data/bots/<botId>/messages/users/<userOpenId>/2026-08-26.jsonl
```

目录名直接使用 QQ 开放平台提供的原始 `groupOpenId` 和 `userOpenId`，不会写入
映射后的群号或 QQ 号。每行既保存便于稳定查询的标准消息字段，也保存原始数据快照：
收到的消息使用 `raw` 保存官方事件，发出的消息使用 `raw_request` 和
`raw_response` 保存实际请求与官方响应。为避免鉴权信息明文落盘，所有形式的
`auth_token` 字段都会被移除；`Buffer`、`ArrayBuffer` 和类型化数组等二进制内容
只保存类型与字节数，不会把完整字节数组写入 JSONL，其余原始字段保持不变。

引用回复、`getMsg()` 和 `getChatHistory()` 会直接查询这些文件，不再使用 7 天
Redis／内存消息缓存。

接收时，插件按 SDK 的 `event.message` 顺序转换消息段。合并转发的外层附件已在
消息段中，兼容字段 `event.attachments` 不会重复追加。正文中的多次 @ 保留原位，
仅补充 `mentions` 中尚未出现的用户。正文图片标签带有 `imageSource: "inline"`，
不能为其他图片提供下载地址。

群聊和好友私聊的 `e.getReply()` 先按当前会话和 `ref_msg_idx` 查找原消息。
已撤回的记录不返回预览。未命中时优先转换 SDK 的 `quoted_message`，包括嵌套
引用和图片。旧版事件可回退到匹配的 `msg_elements`。预览没有可用于撤回的
消息 ID，不会将引用索引当作 `source.seq`。

消息撤回后会追加一条 `type: "recall"` 记录。原消息行仍然保留，但后续消息查询不会
再返回该消息。

默认只保留最近 7 个本地自然日的记录。每个会话在当天首次写入时会检查并删除所有
过期的日期文件；可通过 `messageRetentionDays` 调整天数，设置为 `0` 可永久保留。

### 图片元数据与历史地址

收到的 QQNT 图片和合并转发中的图片保留 `file`、`url`、已有宽高与可选的
`imageInfo`。插件可以调用两个接口。

```js
const image = e.message.find(part => part.type === "image")
if (image?.url) {
  const info = e.bot.getImageInfo(image.url)
  const scope = e._raw_group_id
    ? { groupOpenId: e._raw_group_id }
    : { userOpenId: e._raw_user_id }
  const candidate = await e.bot.resolveImageUrl(image.url, scope)
}
```

- `getImageInfo(url)` 同步调用 SDK。识别成功时返回 `fileId`、图片业务编号
  `mediaAppId`、`spec` 和可选的 `sha1`、`size`（字节）、`createdAt`（毫秒）、
  `fileTtl`（秒），其余地址返回 `undefined`。`fileTtl` 仅为文件时间提示，不能用于判断凭证是否到期。
- `await resolveImageUrl(url, scope)` 要求当前机器人的原始群 OpenID 或私聊用户 OpenID，
  只传其中一个。SDK 从实时普通图片和引用附件获取最新 `rkey`。每个 Bot 的群聊共用一份，
  好友私聊共用另一份，仅替换目标图片的 `rkey`。没有实时凭证时，仅在原会话中按同文件、
  同 SHA-1 和字节数查找完整地址。
  缺少范围或没有候选时返回原地址。地址含访问凭证，请勿把它打印到日志。

实时事件的 `e.getReply()` 同样优先使用 SDK 的最新凭证，缺少凭证时使用本次引用附件的完整地址。命中本地原消息时，
保留消息 ID、发送人、时间和正文，逐张按媒体业务、规格和文件 ID 匹配，文件 ID
不同再比对 SHA-1 与字节数。仅未匹配的图片需要查询历史候选。未命中原消息时，
直接使用事件预览中的匹配附件。引用快照不会覆盖历史记录。

`getMsg()`、`getReply()` 和 `getChatHistory()` 读取历史图片时也会查找候选，
更新运行时消息段，保留原始快照和 JSONL。转发和引用中的图片可以查询，只有当前
会话中未撤回的普通接收附件可提供候选。只在首次需要时读取本地会话记录，按需重建
内存索引。读取日志不会更新实时凭证。插件不下载或验证图片，跨文件替换不保证可用，SDK 重启后等待新的图片附件。

## SDK 生命周期与错误处理

`Bot[id].login()` 和 `Bot[id].logout()` 返回 SDK 启动、停止的 Promise，调用方应使用
`await` 或 `.catch()` 处理失败。退出直接等待 `sdk.stop()` 完成，不依赖接收器再次触发
`close` 事件；完整停止清理能力在新版 SDK 产物同步到插件后生效。

插件会在私聊、群聊、频道消息和绑定命令的异步入口捕获失败，并记录账号及错误。
通知事件保留原有错误处理；进程级未捕获异常继续由 Yunzai 宿主管理。

边界回归测试使用 mock SDK、配置和存储，不连接 QQ，也不加载真实账号数据：

```sh
node --experimental-test-module-mocks --test test/sdkHostErrors.test.js
```

## 已知限制


- 用户映射、群映射依赖 Redis 与本地 JSON 持久化
- QQ 官方 Bot 能力受开放平台权限、事件订阅、沙箱/正式环境影响
- 部分普通 Yunzai 插件可能默认依赖真实 QQ 号，需要先完成用户或群绑定
- 当前项目为二改拆分版本，部分行为可能与原项目不完全一致

## 免责声明

本项目为基于原项目拆分后的二改版本，仅供学习交流和自用参考。使用 QQ 官方机器人能力时，请遵守 QQ 开放平台相关规则与协议。因使用本插件造成的问题需由使用者自行承担。
