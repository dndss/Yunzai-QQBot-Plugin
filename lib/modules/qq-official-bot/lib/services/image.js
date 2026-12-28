"use strict";
var __classPrivateFieldGet = (this && this.__classPrivateFieldGet) || function (receiver, state, kind, f) {
    if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a getter");
    if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
    return kind === "m" ? f : kind === "a" ? f.call(receiver) : f ? f.value : state.get(receiver);
};
var _ImageService_instances, _ImageService_files, _ImageService_latest, _ImageService_lookup;
Object.defineProperty(exports, "__esModule", { value: true });
exports.ImageService = void 0;
const image_1 = require("../message/image.js");
const MAX_FILES = 2048;
const MAX_OBSERVATIONS_PER_FILE = 4;
function imageKey(info, scope) {
    return JSON.stringify([scope, info.mediaAppId, info.spec, info.fileId]);
}
// 只有实时凭证按场景共享。完整地址、来源消息和撤回仍按原始会话定位。
function keyScope(scope) {
    if (typeof scope !== 'string')
        return;
    if (scope === 'group' || /^group:\S/.test(scope))
        return 'group';
    if (scope === 'private' || /^private:\S/.test(scope))
        return 'private';
}
/** 每个 Bot 独立维护实时图片凭证和同文件候选地址，不发起网络请求。 */
class ImageService {
    constructor() {
        _ImageService_instances.add(this);
        _ImageService_files.set(this, new Map());
        _ImageService_latest.set(this, new Map());
    }
    parseUrl(url) {
        return (0, image_1.parseImageUrl)(url);
    }
    parseFileId(fileId) {
        return (0, image_1.parseImageFileId)(fileId);
    }
    /** 仅登记可信附件。timestamp 为消息时间（毫秒），history 只索引完整地址。 */
    observe(url, scope, sourceId, options = {}) {
        if (typeof scope !== 'string' || !scope.trim())
            return;
        const info = (0, image_1.parseImageUrl)(url);
        if (!info)
            return;
        const bucket = keyScope(scope);
        if (bucket && !options.history) {
            const previous = __classPrivateFieldGet(this, _ImageService_latest, "f").get(bucket);
            const timestamp = Number.isFinite(options.timestamp) ? options.timestamp : Date.now();
            if (!previous || timestamp >= previous.timestamp) {
                const value = new URL(url).searchParams.get('rkey');
                __classPrivateFieldGet(this, _ImageService_latest, "f").set(bucket, { scope, sourceId, timestamp, value });
            }
        }
        const key = imageKey(info, scope);
        const record = __classPrivateFieldGet(this, _ImageService_files, "f").get(key) ?? { scope, observations: [] };
        record.observations = record.observations.filter(item => item.url !== url || item.sourceId !== sourceId);
        record.observations.unshift({ url, sourceId });
        if (record.observations.length > MAX_OBSERVATIONS_PER_FILE)
            record.observations.pop();
        __classPrivateFieldGet(this, _ImageService_files, "f").delete(key);
        __classPrivateFieldGet(this, _ImageService_files, "f").set(key, record);
        if (__classPrivateFieldGet(this, _ImageService_files, "f").size > MAX_FILES)
            __classPrivateFieldGet(this, _ImageService_files, "f").delete(__classPrivateFieldGet(this, _ImageService_files, "f").keys().next().value);
        return info;
    }
    /** 只替换匹配范围的 rkey。无实时凭证时返回 undefined，便于调用方选用历史候选。 */
    withLatestKey(url, scope) {
        return this.latestImage(url, scope)?.url;
    }
    /** 每个 Bot 的群聊、私聊各用一份实时凭证，仅同会话返回来源消息 ID。 */
    latestImage(url, scope) {
        const bucket = keyScope(scope);
        const latest = bucket && __classPrivateFieldGet(this, _ImageService_latest, "f").get(bucket);
        if (!latest || !(0, image_1.parseImageUrl)(url))
            return;
        // 逐项定位，保留 fileid 和其他参数原有的顺序、编码及重复项。
        const start = url.indexOf('?') + 1;
        const fields = url.slice(start).split('&');
        // 加前导 & 防止 URLSearchParams 将字段名中的问号当作查询串前缀。
        const index = fields.findIndex(field => field.startsWith('rkey=') ||
            (field.includes('%') && new URLSearchParams('&' + field).has('rkey')));
        if (index < 0)
            return;
        if (new URL(url).searchParams.get('rkey') !== latest.value) {
            fields[index] = fields[index].slice(0, fields[index].indexOf('=') + 1) + latest.value;
            url = url.slice(0, start) + fields.join('&');
        }
        return latest.scope === scope && latest.sourceId ? { url, sourceId: latest.sourceId } : { url };
    }
    /** 优先使用实时凭证，未命中时使用同文件候选或原地址。 */
    resolveUrl(url, scope) {
        return this.withLatestKey(url, scope) ?? __classPrivateFieldGet(this, _ImageService_instances, "m", _ImageService_lookup).call(this, url, scope)[0]?.url ?? url;
    }
    /** 按最近记录优先列出不同于原地址的候选，未验证网络可用性。 */
    alternatives(url, scope) {
        const urls = __classPrivateFieldGet(this, _ImageService_instances, "m", _ImageService_lookup).call(this, url, scope).map(item => item.url);
        return [...new Set(urls)].filter(candidate => candidate !== url);
    }
    /** 原消息撤回或删除时移除该消息提供的所有地址。 */
    forget(scope, sourceId) {
        for (const [key, latest] of __classPrivateFieldGet(this, _ImageService_latest, "f")) {
            if (latest.scope === scope && latest.sourceId === sourceId)
                __classPrivateFieldGet(this, _ImageService_latest, "f").delete(key);
        }
        for (const [key, record] of __classPrivateFieldGet(this, _ImageService_files, "f")) {
            if (record.scope !== scope)
                continue;
            record.observations = record.observations.filter(item => item.sourceId !== sourceId);
            if (!record.observations.length)
                __classPrivateFieldGet(this, _ImageService_files, "f").delete(key);
        }
    }
    clear(scope) {
        if (scope === undefined) {
            __classPrivateFieldGet(this, _ImageService_latest, "f").clear();
            return __classPrivateFieldGet(this, _ImageService_files, "f").clear();
        }
        for (const [key, latest] of __classPrivateFieldGet(this, _ImageService_latest, "f")) {
            if (latest.scope === scope)
                __classPrivateFieldGet(this, _ImageService_latest, "f").delete(key);
        }
        for (const [key, record] of __classPrivateFieldGet(this, _ImageService_files, "f")) {
            if (record.scope === scope)
                __classPrivateFieldGet(this, _ImageService_files, "f").delete(key);
        }
    }
}
exports.ImageService = ImageService;
_ImageService_files = new WeakMap(), _ImageService_latest = new WeakMap(), _ImageService_instances = new WeakSet(), _ImageService_lookup = function _ImageService_lookup(url, scope) {
    if (typeof scope !== 'string' || !scope.trim())
        return [];
    const info = (0, image_1.parseImageUrl)(url);
    if (!info)
        return [];
    return __classPrivateFieldGet(this, _ImageService_files, "f").get(imageKey(info, scope))?.observations ?? [];
};
