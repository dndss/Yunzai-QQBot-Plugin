"use strict";
var __classPrivateFieldGet = (this && this.__classPrivateFieldGet) || function (receiver, state, kind, f) {
    if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a getter");
    if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
    return kind === "m" ? f : kind === "a" ? f.call(receiver) : f ? f.value : state.get(receiver);
};
var _ImageService_instances, _ImageService_files, _ImageService_lookup;
Object.defineProperty(exports, "__esModule", { value: true });
exports.ImageService = void 0;
const image_1 = require("../message/image.js");
const MAX_FILES = 2048;
const MAX_OBSERVATIONS_PER_FILE = 4;
function imageKey(info, scope) {
    return JSON.stringify([scope, info.mediaAppId, info.spec, info.fileId]);
}
/**
 * 单个机器人收到的同文件下载地址。仅显式记录可信来源，按会话隔离；
 * 不发起请求、不改写 URL、不将一张图片的凭证移给另一张图片。
 */
class ImageService {
    constructor() {
        _ImageService_instances.add(this);
        _ImageService_files.set(this, new Map());
    }
    parseUrl(url) {
        return (0, image_1.parseImageUrl)(url);
    }
    parseFileId(fileId) {
        return (0, image_1.parseImageFileId)(fileId);
    }
    /** scope 建议使用带类型的原始会话 ID。传入消息 ID 后可用 forget 撤销该次记录。 */
    observe(url, scope, sourceId) {
        if (typeof scope !== 'string' || !scope.trim())
            return;
        const info = (0, image_1.parseImageUrl)(url);
        if (!info)
            return;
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
    /** 返回最后一次记录的同文件地址。没有记录时保留调用方的地址。 */
    resolveUrl(url, scope) {
        return __classPrivateFieldGet(this, _ImageService_instances, "m", _ImageService_lookup).call(this, url, scope)[0]?.url ?? url;
    }
    /** 按最近记录优先列出不同于原地址的候选，未验证网络可用性。 */
    alternatives(url, scope) {
        const urls = __classPrivateFieldGet(this, _ImageService_instances, "m", _ImageService_lookup).call(this, url, scope).map(item => item.url);
        return [...new Set(urls)].filter(candidate => candidate !== url);
    }
    /** 原消息撤回或删除时移除该消息提供的所有地址。 */
    forget(scope, sourceId) {
        for (const [key, record] of __classPrivateFieldGet(this, _ImageService_files, "f")) {
            if (record.scope !== scope)
                continue;
            record.observations = record.observations.filter(item => item.sourceId !== sourceId);
            if (!record.observations.length)
                __classPrivateFieldGet(this, _ImageService_files, "f").delete(key);
        }
    }
    clear(scope) {
        if (scope === undefined)
            return __classPrivateFieldGet(this, _ImageService_files, "f").clear();
        for (const [key, record] of __classPrivateFieldGet(this, _ImageService_files, "f")) {
            if (record.scope === scope)
                __classPrivateFieldGet(this, _ImageService_files, "f").delete(key);
        }
    }
}
exports.ImageService = ImageService;
_ImageService_files = new WeakMap(), _ImageService_instances = new WeakSet(), _ImageService_lookup = function _ImageService_lookup(url, scope) {
    if (typeof scope !== 'string' || !scope.trim())
        return [];
    const info = (0, image_1.parseImageUrl)(url);
    if (!info)
        return [];
    return __classPrivateFieldGet(this, _ImageService_files, "f").get(imageKey(info, scope))?.observations ?? [];
};
