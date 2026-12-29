"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RawMessageType = void 0;
exports.rawMessageType = rawMessageType;
exports.isRecord = isRecord;
exports.mimeType = mimeType;
exports.mediaUrl = mediaUrl;
exports.parseAttachments = parseAttachments;
exports.indexMentions = indexMentions;
const image_1 = require("./image");
/** 接收端网关类型，与发送接口的 msg_type 分开。 */
var RawMessageType;
(function (RawMessageType) {
    RawMessageType[RawMessageType["Forward"] = 102] = "Forward";
    RawMessageType[RawMessageType["Reference"] = 103] = "Reference";
    RawMessageType[RawMessageType["Nudge"] = 104] = "Nudge";
})(RawMessageType || (exports.RawMessageType = RawMessageType = {}));
/** @internal */
function rawMessageType(value) {
    if (typeof value === 'string' && /^\d+$/.test(value))
        value = Number(value);
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
        return value;
}
/** @internal */
function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
/** @internal */
function mimeType(value) {
    return typeof value === 'string' ? value.split(';', 1)[0].trim().toLowerCase() : '';
}
/** @internal */
function mediaUrl(url) {
    return /^https?:\/\//i.test(url) ? url : 'https://' + url.replace(/^\/\//, '');
}
/** @internal */
function parseAttachments(values) {
    const attachments = new Map();
    if (!Array.isArray(values))
        return attachments;
    // 保留网关下标，跳过无效条目不能改变正文中 attachmentIndex 的含义。
    for (const [index, value] of values.entries()) {
        if (!isRecord(value))
            continue;
        const { content_type, imageInfo: _ignored, imageSource: _source, ...data } = value;
        const mime = mimeType(content_type);
        if (!mime && !data.url && !data.filename && !data.name && !data.file)
            continue;
        const category = mime.split('/', 1)[0];
        const type = category === 'voice' ? 'audio'
            : category === 'image' || category === 'video' || category === 'audio' ? category : 'file';
        if (typeof data.url === 'string' && data.url)
            data.url = mediaUrl(data.url);
        if (type === 'audio' && typeof data.voice_wav_url === 'string' && data.voice_wav_url)
            data.voice_wav_url = mediaUrl(data.voice_wav_url);
        if (data.filename) {
            data.name = data.filename;
            delete data.filename;
        }
        const imageInfo = type === 'image' && (0, image_1.parseImageUrl)(data.url);
        if (imageInfo)
            data.imageInfo = imageInfo;
        attachments.set(index, { mime, segment: { type, data } });
    }
    return attachments;
}
/** @internal */
function indexMentions(values) {
    const mentions = new Map();
    if (!Array.isArray(values))
        return mentions;
    for (const value of values) {
        if (!isRecord(value))
            continue;
        if (value.scope === 'all' && !mentions.has('all'))
            mentions.set('all', value);
        for (const id of [value.id, value.member_openid, value.user_openid]) {
            if (typeof id === 'string' && id && !mentions.has(id))
                mentions.set(id, value);
        }
    }
    return mentions;
}
