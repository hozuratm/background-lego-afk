import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { BackendSupervisor, SERVICE_NAME, portListening } = require('../electron/backend-supervisor.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, '..', 'backend', 'server.mjs');

const mkdtemp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gwc-sup-'));
const cleanup = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function tmpDir(t) {
  const dir = mkdtemp();
  t.after(() => cleanup(dir));
  return dir;
}

function waitFor(supervisor, predicate, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const status = supervisor.status();
      if (predicate(status)) { cleanup(); resolve(status); }
    };
    const cleanup = () => {
      clearTimeout(timer);
      supervisor.off('status', check);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`等待状态超时：${JSON.stringify(supervisor.status())}`));
    }, timeoutMs);
    supervisor.on('status', check);
    check();
  });
}

function getJson(urlPath, headers = {}, port = 8765) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: 3000, headers: { 'X-Window-Console': '1', ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('supervisor：启动真实后端、健康校验、令牌鉴权、优雅关闭并释放端口', { timeout: 40000 }, async t => {
  const dir = tmpDir(t);
  const port = 18901;
  const token = 'supervisor-secret-token-0123456789';
  const logs = [];
  const logger = { info: m => logs.push(m), warn: m => logs.push(m) };
  const supervisor = new BackendSupervisor({ entry, dataDir: dir, token, port, logger, pollIntervalMs: 100 });
  t.after(() => supervisor.stop());

  supervisor.start();
  const ready = await waitFor(supervisor, s => s.state === 'ready' || s.state === 'failed');
  assert.equal(ready.state, 'ready', ready.reason || '');
  assert.ok(ready.pid > 0);
  assert.equal(await portListening('127.0.0.1', port), true);
  assert.ok(fs.existsSync(path.join(dir, 'config.json')), '后端应把配置写到指定数据目录');

  const health = await getJson('/api/health', {}, port);
  assert.equal(health.status, 200);
  assert.equal(health.json.service, SERVICE_NAME);
  assert.equal((await getJson('/api/rules', {}, port)).status, 401);
  assert.equal((await getJson('/api/rules', { Authorization: 'Bearer wrong' }, port)).status, 401);
  assert.equal((await getJson('/api/rules', { Authorization: `Bearer ${token}` }, port)).status, 200);

  const before = Date.now();
  const result = await supervisor.stop();
  assert.equal(result.portReleased, true);
  assert.ok(Date.now() - before < 3000, '优雅关闭应在超时前完成');
  assert.equal(supervisor.status().state, 'stopped');
  assert.equal(supervisor.status().pid, null);
  assert.equal(await portListening('127.0.0.1', port), false, '关闭后端口应释放');
  assert.ok(!logs.join('\n').includes(token), 'supervisor 日志不得包含令牌');
  assert.ok(!JSON.stringify(supervisor.status()).includes(token), '状态中不得包含令牌');
});

test('supervisor：端口被其他服务占用时明确失败且不启动子进程', { timeout: 15000 }, async t => {
  const dir = tmpDir(t);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'some-other-service' }));
  });
  const port = await listen(server);
  t.after(() => new Promise(resolve => server.close(resolve)));

  let spawned = 0;
  const supervisor = new BackendSupervisor({
    entry, dataDir: dir, port, pollIntervalMs: 50, readyTimeoutMs: 1000,
    spawn: (...args) => { spawned += 1; return spawn(...args); },
  });
  supervisor.start();
  const failed = await waitFor(supervisor, s => s.state === 'failed' || s.state === 'ready');
  assert.equal(failed.state, 'failed');
  assert.match(failed.reason, /其他服务占用/);
  assert.equal(spawned, 0, '端口被占用时不应启动子进程');
});

test('supervisor：端口被另一个本服务实例占用时拒绝误连', { timeout: 15000 }, async t => {
  const dir = tmpDir(t);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: SERVICE_NAME, time: new Date().toISOString() }));
  });
  const port = await listen(server);
  t.after(() => new Promise(resolve => server.close(resolve)));

  let spawned = 0;
  const supervisor = new BackendSupervisor({
    entry, dataDir: dir, port, token: 't', spawn: (...args) => { spawned += 1; return spawn(...args); },
  });
  supervisor.start();
  const failed = await waitFor(supervisor, s => s.state === 'failed' || s.state === 'ready');
  assert.equal(failed.state, 'failed');
  assert.match(failed.reason, /另一个后端实例占用/);
  assert.equal(spawned, 0);
});

test('supervisor：后端异常退出后自动重启并恢复就绪', { timeout: 40000 }, async t => {
  const dir = tmpDir(t);
  const port = 18903;
  const supervisor = new BackendSupervisor({
    entry, dataDir: dir, token: 'x', port, pollIntervalMs: 100, restartBackoffMs: [100, 100, 100],
  });
  t.after(() => supervisor.stop());
  supervisor.start();
  const ready = await waitFor(supervisor, s => s.state === 'ready' || s.state === 'failed');
  assert.equal(ready.state, 'ready', ready.reason || '');
  const firstPid = ready.pid;
  process.kill(firstPid);
  await waitFor(supervisor, s => s.state === 'starting' && s.pid === null);
  const again = await waitFor(supervisor, s => s.state === 'ready' || s.state === 'failed');
  assert.equal(again.state, 'ready', again.reason || '');
  assert.notEqual(again.pid, firstPid);
  assert.equal((await getJson('/api/health', {}, port)).status, 200);
});

test('supervisor：连续崩溃超过重启上限后失败，原因已脱敏', { timeout: 20000 }, async t => {
  const dir = tmpDir(t);
  const crash = path.join(dir, 'crash.mjs');
  fs.writeFileSync(crash, "process.stderr.write('boom token=' + process.env.GWC_TOKEN + '\\n'); process.exit(3);\n");
  const token = 'crash-secret-token-abcdef';
  let spawned = 0;
  const supervisor = new BackendSupervisor({
    entry: crash, dataDir: dir, token, port: 18904, pollIntervalMs: 50, readyTimeoutMs: 1000,
    maxRestarts: 2, restartBackoffMs: [30, 30], spawn: (...args) => { spawned += 1; return spawn(...args); },
  });
  supervisor.start();
  const failed = await waitFor(supervisor, s => s.state === 'failed');
  assert.match(failed.reason, /已重启 2 次仍失败/);
  assert.match(failed.reason, /退出码 3/);
  assert.equal(spawned, 3, '初次启动 + 2 次重启');
  assert.ok(!failed.reason.includes(token), '失败原因不得包含令牌');
  assert.ok(failed.reason.includes('[已隐藏]'), '令牌应被替换为占位符');
});

test('supervisor：启动超时后终止子进程并失败', { timeout: 20000 }, async t => {
  const dir = tmpDir(t);
  const hang = path.join(dir, 'hang.mjs');
  fs.writeFileSync(hang, 'setInterval(() => {}, 1000);\n');
  const supervisor = new BackendSupervisor({
    entry: hang, dataDir: dir, port: 18905, pollIntervalMs: 50, readyTimeoutMs: 700,
    maxRestarts: 0, stopTimeoutMs: 500,
  });
  t.after(() => supervisor.stop());
  supervisor.start();
  const failed = await waitFor(supervisor, s => s.state === 'failed');
  assert.match(failed.reason, /启动超时/);
  assert.equal(await portListening('127.0.0.1', 18905), false);
});

test('supervisor：入口文件缺失时立即失败', async t => {
  const dir = tmpDir(t);
  const supervisor = new BackendSupervisor({ entry: path.join(dir, 'missing.mjs'), dataDir: dir, port: 18906 });
  supervisor.start();
  const failed = await waitFor(supervisor, s => s.state === 'failed');
  assert.match(failed.reason, /未找到后端入口文件/);
});

test('supervisor：失败后可手动 retry，再次不可用时重新进入 failed', { timeout: 20000 }, async t => {
  const dir = tmpDir(t);
  const hang = path.join(dir, 'hang2.mjs');
  fs.writeFileSync(hang, 'setInterval(() => {}, 1000);\n');
  const supervisor = new BackendSupervisor({
    entry: hang, dataDir: dir, port: 18907, pollIntervalMs: 50, readyTimeoutMs: 500,
    maxRestarts: 0, stopTimeoutMs: 300,
  });
  t.after(() => supervisor.stop());
  supervisor.start();
  await waitFor(supervisor, s => s.state === 'failed');
  const status = supervisor.retry();
  assert.equal(status.state, 'starting');
  const failed = await waitFor(supervisor, s => s.state === 'failed');
  assert.match(failed.reason, /启动超时/);
  await sleep(50);
});
