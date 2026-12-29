"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Message = void 0;
exports.parseIncomingMessage = parseIncomingMessage;
const reference_1 = require("./reference");
const forward_1 = require("./forward");
const gateway_1 = require("./gateway");
const inline_1 = require("./inline");
function summarize(segments) {
    const brief = segments.map(({ type, data, inlineTag }) => {
        if (type === 'face' && data.text)
            return data.text;
        if (inlineTag)
            return `<${inlineTag}>`;
        if (type === 'text')
            return data.text;
        if (type === 'forward')
            return data.raw;
        const fields = Object.entries(data)
            .filter(([key]) => key !== 'imageInfo')
            .map(([key, value]) => `${key}=${value}`);
        return `<${type},${fields.join(',')}>`;
    }).join('');
    // 摘要同时用于接收日志，完整下载地址仅保留在消息段中。
    return brief.replace(/([?&]rkey=)[^&#\s,"'<>]+/gi, '$1[redacted]');
}
function parseSpecial(payload, type, content) {
    switch (type) {
        case gateway_1.RawMessageType.Forward:
            return { forward: (0, forward_1.parseForwardMessage)(content) };
        case gateway_1.RawMessageType.Reference: {
            const quoted_message = (0, reference_1.parseReferenceMessage)(payload);
            return quoted_message ? { quoted_message } : {};
        }
        case gateway_1.RawMessageType.Nudge:
            // 戳一戳仍通过原消息事件传递，正文和附件继续参与解析。
            return { nudge: (0, gateway_1.isRecord)(payload.nudge) ? payload.nudge : undefined };
        default:
            return {};
    }
}
/** @internal */
function parseIncomingMessage(payload) {
    const content = typeof payload.content === 'string' ? payload.content : '';
    const type = (0, gateway_1.rawMessageType)(payload.message_type);
    const { forward, ...metadata } = parseSpecial(payload, type, content);
    const attachments = (0, gateway_1.parseAttachments)(payload.attachments);
    const mentions = (0, gateway_1.indexMentions)(payload.mentions);
    const segments = [];
    const id = payload.message_reference?.message_id;
    if (typeof id === 'string' && id)
        segments.push({ type: 'reply', data: { id } });
    // 只有成功解析的转发才占用正文，独立附件仍需保留。
    if (forward)
        segments.push({ type: 'forward', data: forward });
    const body = (0, inline_1.parseBody)(forward ? '' : content.trimStart(), attachments, mentions);
    const parts = segments.concat(body);
    const message = parts.map(({ type, data }) => ({ type, data }));
    return {
        message,
        raw_message: summarize(parts),
        raw_message_type: type,
        ...metadata,
    };
}
class Message {
    get self_id() {
        return this.bot.self_id;
    }
    constructor(bot, attrs) {
        this.bot = bot;
        this.sub_type = 'normal';
        const { message_reference, ...otherAttrs } = attrs;
        Object.assign(this, otherAttrs);
        // 子类会将 message_type 设置为 private / group / guild。
        this.raw_message_type = attrs.raw_message_type ?? (0, gateway_1.rawMessageType)(attrs.message_type);
        if (typeof message_reference?.message_id === 'string' && message_reference.message_id) {
            this.source = {
                id: message_reference.message_id,
                message_id: message_reference.message_id,
            };
        }
    }
    get [Symbol.unscopables]() {
        return {
            bot: true
        };
    }
    toJSON() {
        return Object.fromEntries(Object.keys(this)
            .filter(key => {
            return key !== 'bot' && typeof this[key] !== 'function';
        })
            .map(key => [key, this[key]]));
    }
}
exports.Message = Message;
(function (Message) {
    /** 保留原有的消息段、摘要二元组入口。 */
    function parse(payload) {
        const { message, raw_message } = parseIncomingMessage(payload);
        return [message, raw_message];
    }
    Message.parse = parse;
})(Message || (exports.Message = Message = {}));
