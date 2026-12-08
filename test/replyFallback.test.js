import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { mock } from "node:test"

const GROUP_WINDOW = 60 * 60 * 1000
const GROUP_SEQUENCE_CEILING = 50
const logs = []
global.Bot = {
  String: value => String(value),
  makeLog (level, message) { logs.push({ level, message }) },
}

const { MessageService } = await import("../lib/modules/qq-official-bot/lib/services/message.js")
const { installMessageSender } = await import("../lib/messageSender.js")
const { setMessageStoreRoot } = await import("../lib/messageStore.js")
const storeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "qqbot-reply-deadline-"))
setMessageStoreRoot(storeRoot)
mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1791720000000 })

let messageIndex = 0
const markdownImage = [{ type: "markdown", data: { content: "![image](https://example.com/a.jpg)" } }]
const flush = () => new Promise(resolve => setImmediate(resolve))

function createTransport (script) {
  const calls = []
  const request = {
    post: async (url, body, options) => {
      calls.push({ url, body: structuredClone(body), ...options })
      assert.ok(script.length, "Unexpected extra send attempt")
      const step = script.shift()
      if (step instanceof Error) throw step
      if (typeof step === "function") return step(options)
      return { data: step || { id: `sent-${calls.length}` }, status: 200 }
    },
  }
  return { calls, service: new MessageService(request, "appid") }
}

function openApiError (code) {
  return Object.assign(new Error(`Request failed with code(${code})`), { code, err_code: code })
}

function waitForAbort ({ signal }) {
  assert.ok(signal)
  return new Promise((resolve, reject) => {
    const fail = () => reject(Object.assign(new Error("canceled"), { code: "ERR_CANCELED" }))
    if (signal.aborted) fail()
    else signal.addEventListener("abort", fail, { once: true })
  })
}

function createAdapter (quoted = false, credential = "id") {
  const adapter = {
    sep: ":",
    config: { forceVerifyImageResource: true, messageTimeout: 30000, bot: { timeout: 30000 } },
    converter: {
      makeRawMarkdownMsg: async (data, message) => [[
        { type: "reply", data: { [credential]: data.message_id, ...(quoted ? { msg_idx: "REFIDX_ORIGINAL" } : {}) } },
        ...message,
      ]],
      refreshMarkdownImages: async () => { throw new Error("Failed sends must not refresh or retry") },
    },
  }
  installMessageSender(adapter)
  return adapter
}

function createData (service) {
  return {
    self_id: "bot",
    message_type: "group",
    group_id: "group-openid",
    user_id: "user-openid",
    message_id: `ROBOT1.0_ORIGINAL_${++messageIndex}`,
    raw: { timestamp: Date.now() / 1000 },
    _reply_received_at: Date.now(),
    bot: {
      info: { id: "bot-openid" },
      nickname: "bot",
      sdk: {
        sendGroupMessage: (...args) => service.sendGroupMessage(...args),
        sendPrivateMessage: (...args) => service.sendPrivateMessage(...args),
      },
    },
  }
}

try {
  // Existing 30-second settings cannot impose an HTTP timeout.
  {
    let complete
    const { calls, service } = createTransport([
      () => new Promise(resolve => { complete = resolve }),
    ])
    const adapter = createAdapter()
    const data = createData(service)
    let settled = false
    const sending = adapter.sendGroupMsg(data, markdownImage).finally(() => { settled = true })
    await flush()
    assert.equal(calls[0].timeout, 0)
    mock.timers.tick(31000)
    await flush()
    assert.equal(settled, false)
    assert.equal(calls[0].signal.aborted, false)
    assert.equal(calls.length, 1)
    complete({ data: { id: "slow-success" }, status: 200 })
    assert.deepEqual((await sending).message_id, ["slow-success"])
    assert.equal(calls.length, 1)
  }

  // Other early network, API and quoted failures are discarded immediately.
  for (const quoted of [false, true]) {
    for (const error of [
      Object.assign(new Error("connection reset"), { code: "ECONNRESET" }),
      openApiError(304010),
      openApiError(40034024),
      openApiError(40034025),
      openApiError(40034006),
      openApiError(40034100),
      openApiError(40034105),
      openApiError(50055001),
    ]) {
      const { calls, service } = createTransport([error])
      const result = await createAdapter(quoted).sendGroupMsg(createData(service), markdownImage)
      assert.equal(calls.length, 1)
      assert.deepEqual(result.message_id, [])
      assert.equal(result.error[0], error)
    }
  }

  // Final errors use the official three fields; full errors are only logged at debug level.
  for (const error of [
    Object.assign(new Error('Request "/v2/groups/group-openid/messages" failed with code(40054005): 消息被去重，请检查请求msgseq'), {
      err_code: 40054005,
      trace_id: "dedup-trace",
    }),
    Object.assign(new Error("Request failed with status code 400"), {
      response: { data: { err_code: 40054005, message: "消息被去重，请检查请求msgseq", trace_id: "dedup-trace" } },
    }),
  ]) {
    const { service } = createTransport([error])
    logs.length = 0
    const data = createData(service)
    delete data.message_id
    const result = await createAdapter().sendGroupMsg(data, markdownImage)
    assert.equal(result.error[0], error)
    assert.deepEqual(logs.filter(log => log.level === "error"), [{
      level: "error",
      message: ["发送消息错误", {
        err_code: 40054005,
        message: "消息被去重，请检查请求msgseq",
        trace_id: "dedup-trace",
      }],
    }])
    assert.ok(logs.some(log => log.level === "debug" && log.message.includes(error)))
  }

  // Network failures keep their actual message without inventing an OpenAPI code or trace ID.
  {
    const error = Object.assign(new Error("connection reset"), { code: "ECONNRESET" })
    const { service } = createTransport([error])
    logs.length = 0
    await createAdapter().sendGroupMsg(createData(service), markdownImage)
    const errors = logs.filter(log => log.level === "error")
    assert.equal(errors.length, 1)
    assert.deepEqual(errors[0].message, ["发送消息错误", {
      err_code: undefined,
      message: "connection reset",
      trace_id: undefined,
    }])
  }

  // Only documented unavailable passive replies get one active attempt before the local deadline.
  const fallbackCases = [
    { code: 304103, credential: "id" },
    { code: 40034005, credential: "id" },
    { code: 40034026, credential: "event_id" },
    { code: 40034027, credential: "event_id" },
    { code: 40034128, credential: "event_id" },
    { code: 40054005, credential: "id" },
  ]
  for (const { code, credential } of fallbackCases) {
    for (const method of ["sendGroupMsg", "sendFriendMsg"]) {
      for (const quoted of [false, true]) {
        const passiveAttempts = code === 40054005 ? (method === "sendGroupMsg" ? GROUP_SEQUENCE_CEILING : 5) : 1
        const { calls, service } = createTransport([
          ...Array(passiveAttempts).fill(openApiError(code)),
          { id: "fallback-active" },
        ])
        const data = createData(service)
        if (method === "sendFriendMsg") data.message_type = "private"
        const now = Date.now()
        const result = await createAdapter(quoted, credential)[method](data, markdownImage)
        assert.equal(Date.now(), now)
        assert.equal(calls.length, passiveAttempts + 1)
        if (code === 40054005) assert.deepEqual(calls.slice(0, passiveAttempts).map(call => call.body.msg_seq),
          Array.from({ length: passiveAttempts }, (_, index) => index + 1))
        assert.equal(calls[0].body[credential === "id" ? "msg_id" : "event_id"], data.message_id)
        assert.equal(calls[0].signal.aborted, false)
        const activeCall = calls.at(-1)
        assert.equal(activeCall.url, calls[0].url)
        assert.equal("msg_id" in activeCall.body, false)
        assert.equal("event_id" in activeCall.body, false)
        assert.equal("msg_seq" in activeCall.body, false)
        assert.deepEqual(activeCall.body.markdown, calls[0].body.markdown)
        assert.equal(activeCall.signal, undefined)
        if (quoted) assert.deepEqual(activeCall.body.message_reference, { message_id: "REFIDX_ORIGINAL" })
        assert.deepEqual(result.message_id, ["fallback-active"])
        assert.deepEqual(result.error, [])
      }
    }
  }

  // A successful SDK sequence retry must not trigger an active send.
  {
    const { calls, service } = createTransport([
      openApiError(40054005), openApiError(40054005), { id: "passive-sequence-success" },
    ])
    const data = createData(service)
    const result = await createAdapter().sendGroupMsg(data, markdownImage)
    assert.deepEqual(calls.map(call => call.body.msg_seq), [1, 2, 3])
    assert.ok(calls.every(call => call.body.msg_id === data.message_id))
    assert.deepEqual(result.message_id, ["passive-sequence-success"])
    assert.deepEqual(result.error, [])
  }

  // Exhausted sequence retries report the last passive trace and stop after one active failure.
  {
    const failures = Array.from({ length: GROUP_SEQUENCE_CEILING }, (_, index) =>
      Object.assign(openApiError(40054005), { trace_id: `sequence-trace-${index + 1}` }))
    const activeError = Object.assign(openApiError(40054005), { trace_id: "active-dedup-trace" })
    const { calls, service } = createTransport([...failures, activeError])
    logs.length = 0
    const result = await createAdapter().sendGroupMsg(createData(service), markdownImage)
    assert.equal(calls.length, GROUP_SEQUENCE_CEILING + 1)
    assert.equal("msg_id" in calls.at(-1).body, false)
    assert.equal(result.error[0], activeError)
    const errors = logs.filter(log => log.level === "error")
    assert.equal(errors.length, 1)
    assert.equal(errors[0].message[1].reply_failure.err_code, 40054005)
    assert.equal(errors[0].message[1].reply_failure.trace_id, `sequence-trace-${GROUP_SEQUENCE_CEILING}`)
    assert.equal(errors[0].message[1].active_failure.trace_id, "active-dedup-trace")
  }

  // Active fallback failures, including any whitelisted code, cannot trigger more attempts.
  for (const code of [40034105, ...fallbackCases.map(item => item.code)]) {
    const error = openApiError(code)
    error.trace_id = "active-trace"
    const passiveError = openApiError(40034027)
    passiveError.trace_id = "passive-trace"
    const { calls, service } = createTransport([passiveError, error])
    logs.length = 0
    const result = await createAdapter().sendGroupMsg(createData(service), markdownImage)
    assert.equal(calls.length, 2)
    assert.equal("msg_id" in calls[1].body, false)
    assert.deepEqual(result.message_id, [])
    assert.equal(result.error[0], error)
    const details = logs.find(log => log.level === "error" && log.message[1]?.reply_failure)?.message[1]
    assert.equal(logs.filter(log => log.level === "error").length, 1)
    assert.deepEqual(Object.keys(details), ["reply_failure", "active_failure"])
    assert.deepEqual(Object.keys(details.reply_failure), ["err_code", "message", "trace_id"])
    assert.deepEqual(Object.keys(details.active_failure), ["err_code", "message", "trace_id"])
    assert.equal(details.reply_failure.err_code, 40034027)
    assert.equal(details.reply_failure.trace_id, "passive-trace")
    assert.equal(details.active_failure.err_code, code)
    assert.equal(details.active_failure.trace_id, "active-trace")
  }

  // An originally active message never falls back, even for a whitelisted error.
  for (const { code } of fallbackCases) {
    const error = openApiError(code)
    const { calls, service } = createTransport([error])
    const data = createData(service)
    delete data.message_id
    const result = await createAdapter().sendGroupMsg(data, markdownImage)
    assert.equal(calls.length, 1)
    assert.equal(result.error[0], error)
  }

  // A waiting passive request is canceled exactly at the original 60-minute group msg_id deadline.
  for (const quoted of [false, true]) {
    const { calls, service } = createTransport([waitForAbort, { id: "active-success" }])
    const adapter = createAdapter(quoted)
    const data = createData(service)
    const sending = adapter.sendGroupMsg(data, markdownImage)
    await flush()
    mock.timers.tick(GROUP_WINDOW - 1)
    await flush()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].signal.aborted, false)
    mock.timers.tick(1)
    await flush()
    const result = await sending
    assert.equal(calls.length, 2)
    assert.equal(calls[0].signal.aborted, true)
    assert.equal(calls[0].body.msg_id, data.message_id)
    assert.equal("msg_id" in calls[1].body, false)
    assert.equal("msg_seq" in calls[1].body, false)
    assert.equal(calls[1].timeout, 0)
    assert.equal(calls[1].signal, undefined)
    if (quoted) assert.deepEqual(calls[1].body.message_reference, { message_id: "REFIDX_ORIGINAL" })
    assert.deepEqual(result.message_id, ["active-success"])
    assert.deepEqual(result.error, [])
  }

  // Active failure after the deadline is returned once, without another send.
  {
    const error = openApiError(40034105)
    const { calls, service } = createTransport([waitForAbort, error])
    const sending = createAdapter().sendGroupMsg(createData(service), markdownImage)
    await flush()
    mock.timers.tick(GROUP_WINDOW)
    await flush()
    const result = await sending
    assert.equal(calls.length, 2)
    assert.deepEqual(result.message_id, [])
    assert.equal(result.error[0], error)
  }

  // The deadline uses original timestamps, not the time the reply starts.
  for (const format of [
    time => time / 1000,
    time => time,
    time => new Date(time).toISOString(),
  ]) {
    const { calls, service } = createTransport([waitForAbort, { id: "delayed-active" }])
    const data = createData(service)
    data.raw.timestamp = format(Date.now() - (GROUP_WINDOW - 10000))
    const sending = createAdapter().sendGroupMsg(data, markdownImage)
    await flush()
    mock.timers.tick(9999)
    await flush()
    assert.equal(calls.length, 1)
    mock.timers.tick(1)
    await flush()
    await sending
    assert.equal(calls.length, 2)
  }

  // Already expired messages start with one active attempt; failures are discarded.
  {
    const error = openApiError(40034105)
    const { calls, service } = createTransport([error])
    const data = createData(service)
    data.raw.timestamp -= GROUP_WINDOW / 1000
    const result = await createAdapter().sendGroupMsg(data, markdownImage)
    assert.equal(calls.length, 1)
    assert.equal("msg_id" in calls[0].body, false)
    assert.equal(result.error[0], error)
  }

  // A group reply after six minutes remains passive and uses the next SDK sequence.
  {
    const { calls, service } = createTransport([{ id: "early" }, { id: "delayed" }])
    const data = createData(service)
    const adapter = createAdapter()
    await adapter.sendGroupMsg(data, markdownImage)
    mock.timers.tick(6 * 60 * 1000)
    assert.deepEqual((await adapter.sendGroupMsg(data, markdownImage)).message_id, ["delayed"])
    assert.deepEqual(calls.map(call => call.body.msg_seq), [1, 2])
    assert.ok(calls.every(call => call.body.msg_id === data.message_id))
  }

  // Event-only group replies still expire after five minutes.
  {
    const { calls, service } = createTransport([{ id: "event-active" }])
    const data = createData(service)
    data.raw.timestamp -= 300
    const result = await createAdapter(false, "event_id").sendGroupMsg(data, markdownImage)
    assert.deepEqual(result.message_id, ["event-active"])
    assert.equal(calls.length, 1)
    assert.equal("event_id" in calls[0].body, false)
    assert.equal(calls[0].signal, undefined)
  }

  // The existing five-reply limit is retained.
  {
    const { calls, service } = createTransport(Array.from({ length: 6 }, (_, index) => ({ id: `limit-${index}` })))
    const data = createData(service)
    const adapter = createAdapter()
    for (let index = 0; index < 6; index++) await adapter.sendGroupMsg(data, markdownImage)
    assert.deepEqual(calls.slice(0, 5).map(call => call.body.msg_seq), [1, 2, 3, 4, 5])
    assert.equal("msg_id" in calls[5].body, false)
  }

  // Friends use the same cancellation policy and no per-request timeout.
  {
    const { calls, service } = createTransport([waitForAbort, { id: "friend-active" }])
    const data = createData(service)
    data.message_type = "private"
    const sending = createAdapter().sendFriendMsg(data, markdownImage)
    await flush()
    mock.timers.tick(300000)
    await flush()
    assert.deepEqual((await sending).message_id, ["friend-active"])
    assert.equal(calls.length, 2)
    assert.equal(calls[0].url, "/v2/users/user-openid/messages")
    assert.equal(calls[0].timeout, 0)
    assert.equal("msg_id" in calls[1].body, false)
  }
  console.log("reply deadline tests passed")
} finally {
  mock.timers.reset()
  assert.ok(storeRoot.startsWith(path.join(os.tmpdir(), "qqbot-reply-deadline-")))
  await fs.rm(storeRoot, { recursive: true, force: true })
}
