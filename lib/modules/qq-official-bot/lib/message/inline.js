"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseBody = parseBody;
const string_1 = require("../utils/string.js");
const gateway_1 = require("./gateway");
function decodeBase64Text(value) {
    if (!value)
        return;
    try {
        const payload = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
        if (typeof payload?.text === 'string' && payload.text)
            return payload.text;
    }
    catch {
        // 扩展字段无法解码时保留原标签或附件。
    }
}
function attributes(fields) {
    return Object.fromEntries(fields.map(field => {
        const [key, ...values] = field.split('=');
        return [key.trim().toLowerCase(), (0, string_1.trimQuote)(values.join('='))];
    }));
}
function mentionSegment(id, mentions) {
    if (id === 'everyone')
        id = 'all';
    const mention = mentions.get(id) || {};
    const { id: original, ...fields } = mention;
    const user_id = id === 'all' ? id : original || mention.member_openid || mention.user_openid || id;
    // 兼容旧消息段中属性值为字符串的形式，不再把昵称拼进标签后重新拆分。
    const data = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key.toLowerCase(), String(value)]));
    return { type: 'at', data: { ...data, user_id } };
}
// 兼容已有的内联消息段语法。此处的 URL 不参与网关图片凭证登记。
const inlineTypes = new Set([
    'text', 'face', 'at', 'image', 'video', 'audio', 'markdown', 'button', 'link', 'reply', 'ark', 'embed'
]);
function parseTag(tag, mentions) {
    const at = /^@!?([^!,\s]+)$/.exec(tag);
    if (at)
        return mentionSegment(at[1], mentions);
    const emoji = /^(?:emoji|face):(\d+)$/.exec(tag);
    if (emoji)
        return { type: 'face', data: { id: emoji[1] } };
    const [name, ...fields] = tag.split(/,(?=\s*[\w.-]+=)/);
    const type = /^faceType=\d+$/.test(name) ? 'face' : name;
    if (!inlineTypes.has(type) || !fields.length || fields.some(field => field.indexOf('=') <= 0))
        return;
    const data = attributes(fields);
    if (type === 'image') {
        // 文本属性均来自用户输入，不接受自报的图片来源或元数据。
        delete data.imageinfo;
        delete data.imagesource;
        data.imageSource = 'inline';
    }
    if (type === 'face') {
        if (data.faceid) {
            data.id = data.faceid;
            delete data.faceid;
        }
        const text = decodeBase64Text(data.ext);
        if (text) {
            if (!data.id)
                return { type: 'text', data: { text } };
            delete data.ext;
            data.text = text;
        }
        if (!data.id)
            return;
    }
    if (type === 'text' && data.text === undefined)
        return;
    const inlineTag = type === name ? tag
        : ['face', ...fields.map(field => field.replace(/^faceId=/, 'id='))].join(',');
    return { type: type, data, inlineTag };
}
/** @internal */
function parseBody(content, attachments, mentions) {
    const segments = [];
    const hasImage = Array.from(attachments.values()).some(item => item.segment.type === 'image');
    const consumed = new Set();
    const text = (value) => {
        if (value)
            segments.push({ type: 'text', data: { text: value } });
    };
    // 引号内的标签按字面量保留。使用游标避免循环截取剩余正文。
    const tokens = /"[^"]*"|'[^']*'|\x60[^\x60]*\x60|“[^”]*”|‘[^’]*’|<[^<>]+>/g;
    let cursor = 0;
    for (const match of content.matchAll(tokens)) {
        const token = match[0];
        text(content.slice(cursor, match.index));
        cursor = match.index + token.length;
        if (!token.startsWith('<')) {
            text(token);
            continue;
        }
        const tag = token.slice(1, -1);
        if (tag.startsWith('attachmentType=')) {
            const marker = attributes(tag.split(','));
            const index = /^\d+$/.test(marker.attachmentindex) ? Number(marker.attachmentindex) : -1;
            const attachment = attachments.get(index);
            if (attachment?.mime && attachment.mime === (0, gateway_1.mimeType)(marker.attachmenttype)) {
                if (!consumed.has(index)) {
                    const description = decodeBase64Text(marker.description);
                    if (description)
                        attachment.segment.data.description = description;
                    segments.push(attachment.segment);
                    consumed.add(index);
                }
                continue;
            }
        }
        // 图片表情已有对应图片时，不再输出占位表情。
        if (hasImage && /^faceType=6(?:,|$)/.test(tag))
            continue;
        const segment = parseTag(tag, mentions);
        if (segment)
            segments.push(segment);
        else
            text(token);
    }
    text(content.slice(cursor));
    for (const [index, attachment] of attachments) {
        if (!consumed.has(index))
            segments.push(attachment.segment);
    }
    return segments;
}
