"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseImageFileId = parseImageFileId;
exports.parseImageUrl = parseImageUrl;
const MAX_FILE_ID_LENGTH = 4096;
const MAX_URL_LENGTH = 8192;
const MAX_UINT32 = 0xffffffff;
/** 仅读取图片 fileid 使用的顶层 protobuf 字段，不递归解释其他二进制内容。 */
function parseImageFileId(fileId) {
    if (typeof fileId !== 'string' || fileId.length > MAX_FILE_ID_LENGTH ||
        !/^[A-Za-z0-9_-]+={0,2}$/.test(fileId))
        return;
    const bytes = Buffer.from(fileId, 'base64url');
    // Buffer.from 对多余的填充和不完整的尾部很宽容。只有无损解码的 ID 才能参与匹配。
    if (bytes.toString('base64url') !== fileId.replace(/=+$/, '') ||
        (fileId.endsWith('=') && fileId.length % 4 !== 0))
        return;
    let offset = 0;
    function readVarint() {
        let n = 0n;
        for (let shift = 0n; shift < 70n && offset < bytes.length; shift += 7n) {
            const byte = bytes[offset++];
            if (shift === 63n && byte > 1)
                break;
            n |= BigInt(byte & 127) << shift;
            if (!(byte & 128))
                return Number(n);
        }
        return NaN;
    }
    let mediaAppId;
    const metadata = {};
    while (offset < bytes.length) {
        const tag = readVarint();
        if (!Number.isInteger(tag) || tag < 8 || tag > MAX_UINT32)
            return;
        const field = tag >>> 3;
        const wireType = tag & 7;
        if (field === 2) {
            if (metadata.sha1 !== undefined || wireType !== 2 || readVarint() !== 20 ||
                offset + 20 > bytes.length)
                return;
            metadata.sha1 = bytes.toString('hex', offset, offset + 20);
            offset += 20;
        }
        else if (field === 3 || field === 4 || field === 5 || field === 10) {
            if (wireType !== 0)
                return;
            const value = readVarint();
            if (!Number.isSafeInteger(value))
                return;
            if (field === 3) {
                if (metadata.size !== undefined || value === 0)
                    return;
                metadata.size = value;
            }
            else if (field === 4) {
                if (mediaAppId !== undefined || (value !== 1406 && value !== 1407))
                    return;
                mediaAppId = value;
            }
            else if (field === 5) {
                if (metadata.createdAt !== undefined)
                    return;
                metadata.createdAt = Math.floor(value / 1000);
            }
            else {
                if (metadata.fileTtl !== undefined || value > MAX_UINT32)
                    return;
                metadata.fileTtl = value;
            }
        }
        else if (wireType === 0) {
            if (Number.isNaN(readVarint()))
                return;
        }
        else if (wireType === 1 || wireType === 5) {
            offset += wireType === 1 ? 8 : 4;
        }
        else if (wireType === 2) {
            const length = readVarint();
            if (!Number.isInteger(length) || length > bytes.length - offset)
                return;
            offset += length;
        }
        else {
            return;
        }
    }
    if (!mediaAppId || offset !== bytes.length)
        return;
    return { fileId, mediaAppId, spec: 0, ...metadata };
}
/** 解析 QQNT 下载地址。非 QQNT 图片仍由调用方按原地址展示。 */
function parseImageUrl(url) {
    if (typeof url !== 'string' || url.length > MAX_URL_LENGTH ||
        !/^https:\/\/multimedia\.nt\.qq\.com\.cn(?::443)?\/download\?/i.test(url) ||
        /[\s\\#]/.test(url))
        return;
    const parsed = new URL(url);
    if (parsed.pathname !== '/download')
        return;
    const params = parsed.searchParams;
    for (const key of ['appid', 'fileid', 'spec', 'rkey']) {
        if (params.getAll(key).length !== 1)
            return;
    }
    const spec = params.get('spec');
    if (!/^(0|[1-9]\d{0,9})$/.test(spec) || Number(spec) > MAX_UINT32 ||
        !/^[\w-]+={0,2}$/.test(params.get('rkey')))
        return;
    const info = parseImageFileId(params.get('fileid'));
    if (!info || String(info.mediaAppId) !== params.get('appid'))
        return;
    return { ...info, spec: Number(spec) };
}
