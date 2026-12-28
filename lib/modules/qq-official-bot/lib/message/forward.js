"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseForwardMessage = parseForwardMessage;
const attachment_1 = require("./attachment");
const reference_1 = require("./reference");
function splitNumberedSections(content, marker) {
    const matches = [...content.matchAll(marker)];
    if (!matches.length || content.slice(0, matches[0].index).trim())
        return;
    return matches.map((match, index) => {
        const start = (match.index || 0) + match[0].length;
        const end = matches[index + 1]?.index ?? content.length;
        return {
            index: Number(match[1]),
            body: content.slice(start, end).replace(/^\n/, '').replace(/\n+$/, '')
        };
    });
}
function parseForwardNodes(content, nested = false) {
    const marker = nested ? /^--- 第(\d+)条 ---$/gm : /^[ \t]*=== 消息 (\d+) ===$/gm;
    const sections = splitNumberedSections(nested ? (0, reference_1.dedent)(content) : content, marker);
    if (!sections)
        return;
    const nodes = [];
    for (const section of sections) {
        const node = parseForwardNode(nested ? (0, reference_1.dedent)(section.body) : section.body, section.index);
        if (!node)
            return;
        nodes.push(node);
    }
    return nodes;
}
function parseForwardNode(content, index) {
    const nestedPrefix = /^\[消息类型\] 合并转发消息\n\[关联消息\]\n/m.exec(content);
    const nodeContent = nestedPrefix ? content.slice(0, nestedPrefix.index) : content;
    const nestedContent = nestedPrefix ? content.slice(nestedPrefix.index + nestedPrefix[0].length) : '';
    const lines = nodeContent.replace(/\n+$/, '').split('\n');
    let senderIndex = -1;
    let senderName = '';
    for (let i = lines.length - 1; i >= 0; i--) {
        const sender = lines[i].match(/^\[发送者\][ \t]*(.*)$/);
        if (!sender?.[1].trim())
            continue;
        senderIndex = i;
        senderName = sender[1].trim();
        break;
    }
    if (senderIndex < 0)
        return;
    // 只检查发送者之后的协议字段，避免误拆正文里粘贴的引用示例。
    const reference = !nestedContent && senderIndex + 1 < lines.length
        ? (0, reference_1.parseForwardReference)(lines.slice(senderIndex + 1).join('\n'))
        : undefined;
    if (reference)
        lines.splice(senderIndex + 1, lines.length, ...reference.content.split('\n'));
    const attachments = [];
    const contentLines = [];
    for (let i = 0; i < lines.length; i++) {
        if (i === senderIndex)
            continue;
        const attachmentMatch = lines[i].match(/^\[附件(\d+)\][ \t]*(.*)$/);
        if (!attachmentMatch) {
            contentLines.push(lines[i]);
            continue;
        }
        const attachment = (0, attachment_1.parseForwardAttachment)(Number(attachmentMatch[1]), attachmentMatch[2]);
        if (attachment)
            attachments.push(attachment);
        else
            contentLines.push(lines[i]);
    }
    while (contentLines.length && !contentLines[0].trim())
        contentLines.shift();
    while (contentLines.length && !contentLines.at(-1)?.trim())
        contentLines.pop();
    if (contentLines[0]?.startsWith('[消息内容]'))
        contentLines[0] = contentLines[0].slice('[消息内容]'.length).replace(/^ /, '');
    const node = {
        index,
        sender_name: senderName,
        ...(reference ? { quotes: reference.quotes } : {}),
        content: contentLines.join('\n'),
        ...(attachments.length ? { attachments } : {}),
    };
    if (!nestedContent)
        return node;
    const children = parseForwardNodes(nestedContent, true);
    if (!children)
        return;
    node.message_type = 'forward';
    node.children = children;
    return node;
}
function parseForwardMessage(content) {
    const normalized = content.replace(/\r\n/g, '\n').replace(/\n+$/, '');
    const titleMatch = normalized.match(/^\[([^\n]+)\]\n/);
    if (!titleMatch)
        return;
    const nodes = parseForwardNodes(normalized.slice(titleMatch[0].length));
    if (!nodes)
        return;
    return {
        title: titleMatch[1],
        nodes,
        raw: content
    };
}
