// 把后端运行所需的最小文件集复制到 build/backend-runtime，供 electron-builder 作为 extraResources 打包。
// 排除 backend/test、backend/data 以及 koffi 非 win32_x64 的二进制与源码，避免安装包膨胀。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'backend');
const out = path.join(root, 'build', 'backend-runtime');

function copy(rel) {
  const from = path.join(source, rel);
  const to = path.join(out, rel);
  if (!fs.existsSync(from)) throw new Error(`打包后端缺少文件：${rel}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

copy('package.json');
copy('server.mjs');
copy('src');

// ws：仅运行时文件
copy('node_modules/ws/package.json');
copy('node_modules/ws/index.js');
copy('node_modules/ws/wrapper.mjs');
copy('node_modules/ws/lib');

// koffi：仅入口、元数据与 win32_x64 原生模块
copy('node_modules/koffi/package.json');
copy('node_modules/koffi/index.js');
copy('node_modules/koffi/build/koffi/win32_x64/koffi.node');

// 自检：确认已排除的内容不在暂存目录中
const unexpected = [
  'test', 'data', 'node_modules/koffi/doc', 'src/koffi',
  'node_modules/koffi/build/koffi/linux_x64',
  'node_modules/koffi/build/koffi/darwin_x64',
  'node_modules/koffi/build/koffi/win32_ia32',
];
for (const rel of unexpected) {
  if (fs.existsSync(path.join(out, rel))) throw new Error(`暂存目录不应包含：${rel}`);
}
for (const rel of ['server.mjs', 'node_modules/ws/index.js', 'node_modules/koffi/build/koffi/win32_x64/koffi.node']) {
  if (!fs.existsSync(path.join(out, rel))) throw new Error(`暂存目录缺少：${rel}`);
}
console.log(`后端运行时已暂存到 ${path.relative(root, out)}`);
