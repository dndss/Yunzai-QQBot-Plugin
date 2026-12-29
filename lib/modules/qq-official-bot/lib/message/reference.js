"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dedent = dedent;
exports.parseForwardReference = parseForwardReference;
exports.parseReferenceMessage = parseReferenceMessage;
const attachment_1 = require("./attachment");
const image_1 = require("./image");
const gateway_1 = require("./gateway");
const MAX_LENGTH = 64 * 1024;
const MAX_DEPTH = 16;
const MAX_NODES = 100;
function record(value) {
    return (0, gateway_1.isRecord)(value) ? value : undefined;
}
function dedent(content) {
    const lines = content.split('\n');
    let indent = Infinity;
    for (const line of lines) {
        if (!line.trim())
            continue;
        indent = Math.min(indent, line.match(/^[ \t]*/)?.[0].length || 0);
        if (!indent)
            return content;
    }
    return Number.isFinite(indent) && indent > 0 ? lines.map(line => line.slice(indent)).join('\n') : content;
}
// 直接引用的图片可能只有附件，没有 content。仅保留展示字段。
function directNode(element, text) {
    const attachments = [];
    if (Array.isArray(element.attachments)) {
        for (const value of element.attachments.slice(0, MAX_NODES)) {
            const item = record(value);
            if (!item || !(0, gateway_1.mimeType)(item.content_type).startsWith('image/') || typeof item.url !== 'string')
                continue;
            const url = text((0, gateway_1.mediaUrl)(item.url));
            const imageInfo = (0, image_1.parseImageUrl)(url);
            attachments.push({
                index: attachments.length + 1, type: 'image', raw_type: '图片', url,
                ...(typeof item.filename === 'string' ? { file_name: text(item.filename) } : {}),
                ...(Number.isSafeInteger(item.width) && item.width > 0 ? { width: item.width } : {}),
                ...(Number.isSafeInteger(item.height) && item.height > 0 ? { height: item.height } : {}),
                ...(Number.isSafeInteger(item.size) && item.size >= 0 ? { size: item.size } : {}),
                ...(imageInfo ? { imageInfo } : {}),
            });
        }
    }
    if (typeof element.content !== 'string' && !attachments.length)
        return;
    return {
        content: typeof element.content === 'string' ? text(element.content) : '',
        ...(typeof element.msg_idx === 'string' && element.msg_idx ? { msg_idx: element.msg_idx } : {}),
        ...(attachments.length ? { attachments } : {}),
    };
}
function parseSections(content, nested, depth, budget, requireQuote = false) {
    if (depth >= MAX_DEPTH)
        return;
    // 只拆当前层的标记；下层标记带缩进，递归前再统一去缩进。
    const marker = nested ? /^--- 第\d+条 ---$/gm : /^=== 消息 \d+ ===$/gm;
    const matches = [...content.matchAll(marker)];
    if (!matches.length || content.slice(0, matches[0].index).trim())
        return;
    const nodes = [];
    for (let index = 0; index < matches.length; index++) {
        if (budget.remaining-- <= 0)
            return;
        const start = matches[index].index + matches[index][0].length;
        const end = matches[index + 1]?.index ?? content.length;
        const body = dedent(content.slice(start, end).replace(/^\n/, '').replace(/\n+$/, ''));
        const lines = body.split('\n');
        const related = lines.indexOf('[关联消息]');
        const header = related < 0 ? lines : lines.slice(0, related);
        const type = header.findIndex(line => /^\[消息类型\][ \t]*\S/.test(line));
        if (type < 0 || (requireQuote && !/^\[消息类型\][ \t]*引用消息[ \t]*$/.test(header[type])))
            return;
        const attachments = [];
        const text = [];
        for (const [position, line] of header.entries()) {
            if (position === type || !line.trim() && position > type)
                continue;
            const match = line.match(/^\[附件(\d+)\][ \t]*(.*)$/);
            if (match) {
                const attachment = (0, attachment_1.parseForwardAttachment)(Number(match[1]), match[2]);
                if (!attachment)
                    return;
                attachments.push(attachment);
            }
            else if (position < type)
                text.push(line);
            else
                return;
        }
        if (text.length && !text[0].startsWith('[消息内容]'))
            return;
        const node = { content: text.join('\n').replace(/^\[消息内容\][ \t]?/, '') };
        if (attachments.length)
            node.attachments = attachments;
        if (related >= 0) {
            const children = parseSections(dedent(lines.slice(related + 1).join('\n')), true, depth + 1, budget);
            if (!children)
                return;
            node.children = children;
        }
        nodes.push(node);
    }
    return nodes;
}
/** 拆分合并转发节点的引用区。格式不完整时由调用方保留正文。 */
function parseForwardReference(content) {
    if (!content.includes('[关联消息]') || content.length > MAX_LENGTH)
        return;
    const normalized = content.replace(/\r\n/g, '\n');
    const separator = /^\[关联消息\]\n(?=--- 第\d+条 ---$)/m.exec(normalized);
    if (!separator)
        return;
    const text = normalized.slice(0, separator.index).trimEnd();
    if (/^\[消息类型\][ \t]*合并转发消息$/m.test(text))
        return;
    const body = normalized.slice(separator.index + separator[0].length);
    const quotes = parseSections(body, true, 0, { remaining: MAX_NODES }, true);
    if (quotes)
        return { content: text.replace(/(?:^|\n)\[消息类型\][ \t]*引用消息$/, ''), quotes };
}
/** 解析 message_type=103 的引用快照，不推测或重写消息 ID。 */
function parseReferenceMessage(payload) {
    if ((0, gateway_1.rawMessageType)(payload.message_type) !== gateway_1.RawMessageType.Reference)
        return;
    const elements = Array.isArray(payload.msg_elements) ? payload.msg_elements : [];
    const parallel = record(payload.parallel_message);
    const parallelNodes = Array.isArray(parallel?.msg_nodes) ? parallel.msg_nodes : [];
    const nodes = [];
    const unparsed = [];
    let remainingLength = MAX_LENGTH;
    const budget = { remaining: MAX_NODES };
    let truncated = elements.length > MAX_NODES || parallelNodes.length > MAX_NODES;
    const boundedText = (text) => {
        const bounded = text.slice(0, remainingLength);
        remainingLength -= bounded.length;
        if (bounded.length < text.length)
            truncated = true;
        return bounded;
    };
    for (const value of elements.slice(0, MAX_NODES)) {
        const element = record(value);
        if (!element)
            continue;
        const direct = directNode(element, boundedText);
        if (!direct)
            continue;
        const content = direct.content;
        const normalized = content.replace(/\r\n/g, '\n').replace(/\n+$/, '');
        if (/^=== 消息 \d+ ===(?:\n|$)/.test(normalized)) {
            const parsed = parseSections(normalized, false, 0, budget);
            if (!parsed) {
                unparsed.push(content);
                continue;
            }
            // 单条预览的元数据属于这一条，不能分配给多个独立节点。
            if (parsed.length === 1) {
                const node = parsed[0];
                if (direct.msg_idx)
                    node.msg_idx = direct.msg_idx;
                if (direct.attachments) {
                    const urls = new Set(direct.attachments.map(item => item.url));
                    node.attachments = direct.attachments.concat((node.attachments || []).filter(item => !urls.has(item.url)));
                }
            }
            nodes.push(...parsed);
        }
        else if (direct.attachments || element.message_type !== undefined || typeof element.msg_idx === 'string') {
            if (budget.remaining-- <= 0) {
                truncated = true;
                break;
            }
            nodes.push(direct);
        }
        else if (content) {
            unparsed.push(content);
        }
    }
    // 完整快照优先；快照缺失或格式变化时仍保留直接引用内容。
    if (!nodes.length || (nodes.length === 1 && !nodes[0].content.trim() && !nodes[0].attachments)) {
        const fallback = parallelNodes.slice(0, MAX_NODES).flatMap(value => {
            const item = record(value);
            const node = item && directNode(item, boundedText);
            return node ? [node] : [];
        });
        if (!nodes.length)
            nodes.push(...fallback);
        else if (fallback.length === 1 && fallback[0].attachments)
            nodes[0].attachments = fallback[0].attachments;
    }
    if (!nodes.length && !unparsed.length && !truncated)
        return;
    return {
        nodes,
        ...(unparsed.length ? { raw: unparsed.join('\n') } : {}),
        ...(truncated || budget.remaining < 0 ? { truncated: true } : {}),
    };
}
