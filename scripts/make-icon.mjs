// 生成 build/icon.ico（多尺寸 32 位 DIB），供安装器、exe、窗口与托盘使用。
// 纯 Node 实现，无外部依赖；输出为 Windows 通用 ICO 格式（16–256 像素）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'build', 'icon.ico');
const sizes = [16, 24, 32, 48, 64, 128, 256];

const COLORS = {
  bg: [16, 19, 28, 255],
  border: [88, 147, 255, 255],
  accent: [120, 210, 255, 255],
};

function insideRounded(x, y, x0, y0, x1, y1, r) {
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function insideRect(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/** 返回归一化坐标 (u,v ∈ [0,1]) 的颜色，透明返回 null。 */
function shade(u, v) {
  if (!insideRounded(u, v, 0.02, 0.02, 0.98, 0.98, 0.2)) return null;
  if (!insideRounded(u, v, 0.095, 0.095, 0.905, 0.905, 0.135)) return COLORS.border;
  // 内部窗口图形：外框 + 标题栏 + 右侧窗格
  const frame = 0.055;
  const winOuter = insideRect(u, v, 0.24, 0.25, 0.76, 0.75);
  const winInner = insideRect(u, v, 0.24 + frame, 0.25 + frame, 0.76 - frame, 0.75 - frame);
  if (winOuter && !winInner) return COLORS.accent;
  if (insideRect(u, v, 0.24, 0.385, 0.76, 0.44)) return COLORS.accent;
  if (insideRect(u, v, 0.53, 0.44, 0.575, 0.75 - frame)) return COLORS.accent;
  return COLORS.bg;
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const ss = 3;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const c = shade(u, v);
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; a += c[3];
        }
      }
      const n = ss * ss;
      const alpha = a / n;
      const idx = (y * size + x) * 4;
      // 预乘平均后还原颜色，避免边缘发黑
      const cover = a / 255;
      pixels[idx] = cover > 0 ? Math.round(r / cover) : 0;
      pixels[idx + 1] = cover > 0 ? Math.round(g / cover) : 0;
      pixels[idx + 2] = cover > 0 ? Math.round(b / cover) : 0;
      pixels[idx + 3] = Math.round(alpha);
    }
  }
  return pixels;
}

function dibEntry(size) {
  const rgba = render(size);
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);          // biSize
  header.writeInt32LE(size, 4);         // biWidth
  header.writeInt32LE(size * 2, 8);     // biHeight（XOR + AND 两倍）
  header.writeUInt16LE(1, 12);          // biPlanes
  header.writeUInt16LE(32, 14);         // biBitCount
  header.writeUInt32LE(0, 16);          // BI_RGB
  header.writeUInt32LE(size * size * 4, 20);
  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const srcRow = size - 1 - y; // 自下而上
    for (let x = 0; x < size; x += 1) {
      const s = (srcRow * size + x) * 4;
      const d = (y * size + x) * 4;
      xor[d] = rgba[s + 2];       // B
      xor[d + 1] = rgba[s + 1];   // G
      xor[d + 2] = rgba[s];       // R
      xor[d + 3] = rgba[s + 3];   // A
    }
  }
  const maskRow = Math.ceil(size / 32) * 4;
  const and = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y += 1) {
    const srcRow = size - 1 - y;
    for (let x = 0; x < size; x += 1) {
      const alpha = rgba[(srcRow * size + x) * 4 + 3];
      if (alpha < 128) and[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, xor, and]);
}

const images = sizes.map(size => ({ size, data: dibEntry(size) }));
const headerSize = 6 + 16 * images.length;
const header = Buffer.alloc(headerSize);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = headerSize;
images.forEach(({ size, data }, index) => {
  const base = 6 + index * 16;
  header.writeUInt8(size >= 256 ? 0 : size, base);
  header.writeUInt8(size >= 256 ? 0 : size, base + 1);
  header.writeUInt8(0, base + 2);
  header.writeUInt8(0, base + 3);
  header.writeUInt16LE(1, base + 4);
  header.writeUInt16LE(32, base + 6);
  header.writeUInt32LE(data.length, base + 8);
  header.writeUInt32LE(offset, base + 12);
  offset += data.length;
});
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([header, ...images.map(i => i.data)]));
console.log(`已生成 ${path.relative(root, out)}（${sizes.join('/')}，${fs.statSync(out).size} 字节）`);
