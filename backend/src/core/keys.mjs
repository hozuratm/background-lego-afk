/**
 * KeyboardEvent.code -> Windows 虚拟键码映射。
 * 仅用于向目标窗口投递窗口消息（PostMessage），不会调用全局 SendInput。
 */
const map = {
  Space: 0x20, Enter: 0x0d, NumpadEnter: 0x0d, Escape: 0x1b, Tab: 0x09, Backspace: 0x08,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28,
  Insert: 0x2d, Delete: 0x2e, Home: 0x24, End: 0x23, PageUp: 0x21, PageDown: 0x22,
  CapsLock: 0x14, ShiftLeft: 0xa0, ShiftRight: 0xa1, ControlLeft: 0xa2, ControlRight: 0xa3,
  AltLeft: 0xa4, AltRight: 0xa5, MetaLeft: 0x5b, MetaRight: 0x5c,
};
for (let i = 0; i < 26; i += 1) map[`Key${String.fromCharCode(65 + i)}`] = 0x41 + i;
for (let i = 0; i <= 9; i += 1) {
  map[`Digit${i}`] = 0x30 + i;
  map[`Numpad${i}`] = 0x60 + i;
}
for (let i = 1; i <= 12; i += 1) map[`F${i}`] = 0x6f + i;
map.NumpadMultiply = 0x6a; map.NumpadAdd = 0x6b; map.NumpadSubtract = 0x6d;
map.NumpadDecimal = 0x6e; map.NumpadDivide = 0x6f;

/** 需要设置 lParam 扩展位（bit 24）的按键。 */
const extended = new Set([
  'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Insert', 'Delete', 'Home', 'End',
  'PageUp', 'PageDown', 'ControlRight', 'AltRight', 'NumpadEnter', 'NumpadDivide', 'MetaLeft', 'MetaRight',
]);

export const KEY_CODES = Object.freeze(map);
export const EXTENDED_KEYS = extended;

export function toVirtualKey(code) {
  return Object.hasOwn(map, code) ? map[code] : null;
}

export function isSupportedKeyCode(code) {
  return typeof code === 'string' && Object.hasOwn(map, code);
}
