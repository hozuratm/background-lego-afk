// 从 src/assets/app-icon.png 生成 build/icon.ico（多尺寸 32 位 DIB），供安装器、exe、窗口与托盘使用。
// 使用 Windows 自带的 PowerShell + System.Drawing 做高质量缩放，Node 负责组装 ICO 容器。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'src', 'assets', 'app-icon.png');
const out = path.join(root, 'build', 'icon.ico');
const sizes = [16, 24, 32, 48, 64, 128, 256];

if (!fs.existsSync(source)) throw new Error(`图标源文件不存在：${source}`);
if (process.platform !== 'win32') throw new Error('生成 Windows .ico 图标需要在 Windows 上运行');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gwc-icon-'));
try {
  const ps = [
    'Add-Type -AssemblyName System.Drawing',
    '$src = [System.Drawing.Image]::FromFile($env:GWC_ICON_SRC)',
    'foreach ($sizeText in $env:GWC_ICON_SIZES.Split(",")) {',
    '  $size = [int]$sizeText',
    '  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)',
    '  $g = [System.Drawing.Graphics]::FromImage($bmp)',
    '  $g.Clear([System.Drawing.Color]::Transparent)',
    '  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality',
    '  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality',
    '  $g.DrawImage($src, 0, 0, $size, $size)',
    '  $g.Dispose()',
    '  $rect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)',
    '  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)',
    '  $bytes = New-Object byte[] ($data.Stride * $size)',
    '  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)',
    '  $bmp.UnlockBits($data)',
    '  [System.IO.File]::WriteAllBytes((Join-Path $env:GWC_ICON_OUT ("icon-{0}.bgra" -f $size)), $bytes)',
    '  $bmp.Dispose()',
    '}',
    '$src.Dispose()',
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    env: { ...process.env, GWC_ICON_SRC: source, GWC_ICON_OUT: tmp, GWC_ICON_SIZES: sizes.join(',') },
    encoding: 'utf8', windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`PowerShell 缩放图标失败：${result.stderr || result.stdout}`);

  function dibEntry(size) {
    const raw = fs.readFileSync(path.join(tmp, `icon-${size}.bgra`));
    const stride = size * 4;
    if (raw.length < stride * size) throw new Error(`图标 ${size}px 像素数据不完整`);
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
      raw.copy(xor, y * stride, srcRow * stride, srcRow * stride + stride);
    }
    const maskRow = Math.ceil(size / 32) * 4;
    const and = Buffer.alloc(maskRow * size);
    for (let y = 0; y < size; y += 1) {
      const srcRow = size - 1 - y;
      for (let x = 0; x < size; x += 1) {
        const alpha = raw[srcRow * stride + x * 4 + 3];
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
  console.log(`已从 ${path.relative(root, source)} 生成 ${path.relative(root, out)}（${sizes.join('/')}，${fs.statSync(out).size} 字节）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
