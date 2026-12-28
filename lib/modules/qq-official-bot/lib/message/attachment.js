"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseForwardAttachment = parseForwardAttachment;
const image_1 = require("./image");
function parseForwardAttachment(index, content) {
    const fieldPattern = /(?:^|[ \t]+)(类型|文件名|尺寸|大小|URL):/g;
    const matches = [...content.matchAll(fieldPattern)];
    const fields = {};
    for (let i = 0; i < matches.length; i++) {
        const match = matches[i];
        const start = (match.index || 0) + match[0].length;
        const end = matches[i + 1]?.index ?? content.length;
        fields[match[1]] = content.slice(start, end).trim();
    }
    const rawType = fields['类型'];
    if (!rawType)
        return;
    let type = 'file';
    if (rawType === '动图' || rawType.includes('图片'))
        type = 'image';
    else if (rawType.includes('视频'))
        type = 'video';
    else if (rawType.includes('语音') || rawType.includes('音频'))
        type = 'audio';
    const size = fields['尺寸']?.match(/^(\d+)x(\d+)$/i);
    const imageInfo = type === 'image' ? (0, image_1.parseImageUrl)(fields['URL']) : undefined;
    return {
        index,
        type,
        raw_type: rawType,
        ...(fields['文件名'] ? { file_name: fields['文件名'] } : {}),
        ...(size ? { width: Number(size[1]), height: Number(size[2]) } : {}),
        ...(fields['大小'] ? { size_text: fields['大小'] } : {}),
        ...(fields['URL'] ? { url: fields['URL'] } : {}),
        ...(imageInfo ? { imageInfo } : {}),
        ...(rawType === '动图' ? { animated: true } : {}),
    };
}
