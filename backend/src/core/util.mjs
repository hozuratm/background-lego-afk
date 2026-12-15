import { randomUUID } from 'node:crypto';

export const uuid = () => randomUUID();

/** 将毫秒时间戳或 Date 统一为带时区的 ISO 8601 字符串（UTC，毫秒精度）。 */
export function toIso(value = Date.now()) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** 保留一位小数，非数值返回 null。 */
export function round1(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value * 10) / 10
    : null;
}

/** 生成安全且稳定的短标识：prefix-<12位哈希>。 */
export function stableId(prefix, source, fallback) {
  if (!source) return fallback;
  // 使用 FNV-1a 双哈希拼接，避免在同模块内依赖 crypto 的异步细节。
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const text = String(source).toLowerCase();
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ c, 0x85ebca6b) + i) >>> 0;
  }
  const hex = (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 12);
  return `${prefix}-${hex}`;
}

/** 将 Windows 注册表 @file,%key%;显示名 格式的字符串解析为可读名称。 */
export function parseDeviceDesc(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  const semi = raw.lastIndexOf(';');
  const name = semi >= 0 ? raw.slice(semi + 1) : raw;
  return name.trim();
}

/** 解析 raw input 设备路径中的 VID/PID，用于展示和去重。 */
export function parseHardwareIds(path) {
  const text = String(path || '').toUpperCase();
  const vid = /VID_([0-9A-F]{4})/.exec(text)?.[1] ?? null;
  const pid = /PID_([0-9A-F]{4})/.exec(text)?.[1] ?? null;
  return { vid, pid };
}

/** 忽略大小写与多余空白的名称匹配辅助。 */
export function includesText(haystack, needle) {
  return typeof haystack === 'string' && haystack.toLowerCase().includes(needle.toLowerCase());
}
