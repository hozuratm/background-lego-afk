import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.join(here, '..', 'server.mjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function getHealth(port) {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 500, headers: { 'X-Window-Console': '1' } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode === 200));
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

async function waitHealthy(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await getHealth(port)) return true;
    await sleep(100);
  }
  return false;
}

function startBackend(port, dataDir) {
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, GWC_PORT: String(port), GWC_DATA_DIR: dataDir, GWC_TOKEN: 'lifecycle-token', GWC_CONTROL_STDIN: '1' },
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  return { child, output: () => output };
}

function waitExit(child, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) { resolve(child.exitCode); return; }
    const timer = setTimeout(() => reject(new Error('等待后端退出超时')), timeoutMs);
    child.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
}

test('后端生命周期：stdin 发送 shutdown 后优雅退出并释放端口', { timeout: 20000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwc-life-'));
  const port = 18911;
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const { child, output } = startBackend(port, dir);
  t.after(() => { try { child.kill(); } catch { /* ignore */ } });
  assert.equal(await waitHealthy(port), true, `后端未就绪：${output()}`);
  assert.equal(await getHealth(port), true);
  child.stdin.write('shutdown\n');
  const code = await waitExit(child);
  assert.equal(code, 0);
  assert.equal(await getHealth(port), false, '退出后端口应释放');
  assert.ok(!output().includes('lifecycle-token'), '后端输出不得包含令牌');
});

test('后端生命周期：父进程关闭 stdin 后自动退出，避免残留', { timeout: 20000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwc-life-'));
  const port = 18912;
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const { child, output } = startBackend(port, dir);
  t.after(() => { try { child.kill(); } catch { /* ignore */ } });
  assert.equal(await waitHealthy(port), true, `后端未就绪：${output()}`);
  child.stdin.end();
  const code = await waitExit(child);
  assert.equal(code, 0);
  assert.equal(await getHealth(port), false);
});
