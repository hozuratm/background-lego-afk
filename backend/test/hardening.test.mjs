import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { Backend } from '../src/app.mjs';
import { startServer } from '../server.mjs';
import { evaluateRule, RuleEngine } from '../src/core/rules.mjs';
import { NoticeService } from '../src/core/notices.mjs';
import { Logger } from '../src/core/logger.mjs';
import { ConfigStore, RuleStore, atomicWriteJson } from '../src/core/store.mjs';
import { validateTarget } from '../src/core/validation.mjs';
import { MockPlatform } from './helpers/mock-platform.mjs';

const mkdtemp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gwc-hard-'));
const cleanup = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function harness(t, backendOptions = {}) {
  const dir = mkdtemp();
  const clock = {
    t: Date.parse('2026-12-15T06:00:00.000Z'),
    now() { return new Date(this.t); },
    advance(ms) { this.t += ms; },
  };
  const platform = new MockPlatform({ clock });
  const backend = new Backend({
    platform, dataDir: dir, now: () => clock.now(), autoTick: false, loggerOptions: { console: false }, ...backendOptions,
  });
  const events = [];
  const original = backend.bus.emit.bind(backend.bus);
  backend.bus.emit = (type, extra) => { const ev = original(type, extra); events.push(ev); return ev; };
  for (const rule of backend.listRules()) backend.deleteRule(rule.id);
  const step = async (ms = 500) => { clock.advance(ms); await backend.tick(); };
  t.after(() => { backend.stop(); cleanup(dir); });
  return { dir, clock, platform, backend, events, step };
}

const baseState = () => ({
  at: 1000,
  process: { running: true, pid: 10, pids: [10] },
  window: { hwnd: 1, minimized: false, focused: true, responsive: true, blurSince: null },
  game: { cpuPercent: 10, memoryMiB: 1000, gpuPercent: 10 },
  devices: [{ id: 'xinput-0', kind: 'controller', name: '手柄 A', connected: true }],
});

// ---------------------------------------------------------------- 规则

test('规则：冷却时间内的重复触发被抑制，并记录最近触发时间', () => {
  let now = 0;
  const rules = [{ id: 'c', kind: 'cpu_high', enabled: true, threshold: 50, intervalMs: 500, cooldownMs: 10000 }];
  const monitor = { state: baseState() };
  const notices = [];
  const engine = new RuleEngine({ ruleStore: { list: () => rules.map(r => ({ ...r })) }, monitor, onNotice: n => notices.push(n), now: () => new Date(now) });
  const set = cpu => { monitor.state.game.cpuPercent = cpu; };
  engine.check(0);
  set(80); engine.check(1000);
  assert.equal(notices.length, 1);
  assert.equal(engine.lastTriggeredAt('c'), new Date(1000).toISOString());
  set(20); engine.check(2000);
  set(80); engine.check(3000); // 冷却中
  assert.equal(notices.length, 1, '冷却期内不重复提醒');
  set(20); engine.check(4000);
  set(80); engine.check(12000); // 冷却结束
  assert.equal(notices.length, 2);
});

test('规则：进程在两次评估之间退出并重启，PID 变化也会提醒', () => {
  const rule = { id: 'p', kind: 'process_exit', enabled: true, threshold: null, intervalMs: 500, cooldownMs: 0 };
  const rt = {};
  const state = baseState();
  assert.equal(evaluateRule(rule, rt, state, 0), null);
  state.process.pid = 99;
  const notice = evaluateRule(rule, rt, state, 1000);
  assert.match(notice.message, /已退出并重新启动/);
  assert.equal(evaluateRule(rule, rt, state, 2000), null);
});

test('规则：状态迁移类规则每个周期都评估，不受 intervalMs 限制', () => {
  const rules = [{ id: 'e', kind: 'process_exit', enabled: true, threshold: null, intervalMs: 60000, cooldownMs: 0 }];
  const monitor = { state: baseState() };
  const notices = [];
  const engine = new RuleEngine({ ruleStore: { list: () => rules.map(r => ({ ...r })) }, monitor, onNotice: n => notices.push(n), now: () => new Date(0) });
  engine.check(0);
  monitor.state.process.running = false;
  engine.check(500);
  assert.equal(notices.length, 1, '60 秒间隔不应让退出事件延迟');
});

test('规则：手柄数量没有减少（仅换槽位）不算断开', () => {
  const rule = { id: 'd', kind: 'controller_disconnect', enabled: true, threshold: null, intervalMs: 500, cooldownMs: 0 };
  const rt = {};
  const state = baseState();
  evaluateRule(rule, rt, state, 0);
  state.devices = [{ id: 'xinput-1', kind: 'controller', name: '手柄 A', connected: true }];
  assert.equal(evaluateRule(rule, rt, state, 500), null);
  state.devices = [];
  assert.match(evaluateRule(rule, rt, state, 1000).message, /已断开连接/);
});

// ---------------------------------------------------------------- 通知限流

test('通知：系统通知与声音有全局限流，超出的仍记录历史但不弹出', () => {
  const sent = [];
  const platform = { notify: (title, message) => sent.push(message), playSound: () => sent.push('sound') };
  let nowMs = 0;
  const service = new NoticeService({
    bus: { emit() {} }, configStore: { get: () => ({ windowsNotifications: true, sound: false }) },
    platform, logger: null, now: () => new Date(nowMs), deliverLimit: 3, deliverWindowMs: 60000,
  });
  return (async () => {
    for (let i = 0; i < 6; i += 1) service.create({ kind: 'cpu_high', severity: 'warn', message: `m${i}` });
    await sleep(10);
    assert.equal(sent.length, 3);
    assert.equal(service.list().length, 6, '历史仍完整记录');
    nowMs += 61000;
    service.create({ kind: 'cpu_high', severity: 'warn', message: 'later' });
    await sleep(10);
    assert.equal(sent.length, 4, '窗口过后恢复发送');
  })();
});

// ---------------------------------------------------------------- 监控

test('监控：暂停期间不再采集，恢复后继续；窗口操作仍可强制刷新', async t => {
  const h = harness(t);
  h.platform.startGame();
  await h.step(500);
  assert.equal(h.backend.monitor.state.process.running, true);
  h.backend.pauseMonitor();
  assert.equal(h.backend.monitorStatus().paused, true);
  h.platform.exitGame();
  await h.step(500);
  assert.equal(h.backend.monitor.state.process.running, true, '暂停时状态保持不变');
  await h.backend.resumeMonitor();
  await h.step(500);
  assert.equal(h.backend.monitor.state.process.running, false);
  assert.ok(h.events.some(e => e.type === 'monitor_changed' && e.paused === true));
});

test('监控：状态迁移推送细分事件（进程、窗口、焦点、设备）', async t => {
  const h = harness(t);
  await h.step(500);
  h.platform.startGame();
  await h.step(500);
  h.platform.focusOther();
  await h.step(500);
  h.platform.addDevice({ id: 'xinput-1', kind: 'controller', name: '手柄 2', connected: true, batteryPercent: null });
  await h.step(500);
  h.platform.removeDevice('xinput-1');
  await h.step(500);
  h.platform.exitGame();
  await h.step(500);
  const types = new Set(h.events.map(e => e.type));
  for (const type of ['fortnite.process_started', 'fortnite.window_found', 'window.focus_changed',
    'input.device_connected', 'input.device_disconnected', 'fortnite.process_exited', 'fortnite.window_lost']) {
    assert.ok(types.has(type), `缺少事件 ${type}`);
  }
});

test('监控：休眠唤醒或系统时间跳变后，失焦计时重新开始', async t => {
  const h = harness(t);
  h.platform.startGame();
  await h.step(500);
  h.platform.focusOther();
  await h.step(500);
  const since = h.backend.monitor.state.window.blurSince;
  await h.step(600000); // 模拟休眠 10 分钟
  assert.ok(h.backend.monitor.state.window.blurSince > since, '失焦起点应重置，而不是累计休眠时间');
});

test('监控：前台窗口标题默认脱敏，显式开启后才暴露', async t => {
  const h = harness(t);
  h.platform.startGame();
  h.platform.focusOther('银行登录 - 浏览器', 'chrome.exe');
  await h.step(500);
  assert.equal(h.backend.monitor.state.foreground.title, 'chrome.exe');
  assert.ok(!JSON.stringify(h.backend.monitor.state.foreground).includes('银行'));
  const h2 = harness(t, { exposeForegroundTitle: true });
  h2.platform.startGame();
  h2.platform.focusOther('文档 - 记事本', 'notepad.exe');
  await h2.step(500);
  assert.equal(h2.backend.monitor.state.foreground.title, '文档 - 记事本');
});

test('监控：资源统计返回当前值、平均值与峰值', async t => {
  const h = harness(t);
  h.platform.startGame();
  for (const cpu of [10, 30, 20]) {
    h.platform.gameResources = { cpuPercent: cpu, memoryMiB: 3000, gpuPercent: 10 };
    await h.step(500);
  }
  const stats = h.backend.resourceStats();
  assert.equal(stats.game.cpuPercent.current, 20);
  assert.equal(stats.game.cpuPercent.peak, 30);
  assert.equal(stats.game.cpuPercent.average, 20);
  assert.ok(stats.samples >= 3);
});

test('监控目标：校验参数，自动化在手动目标下被拒绝', async t => {
  assert.equal(validateTarget(null), null);
  assert.deepEqual(validateTarget({ pid: 1234 }), { pid: 1234 });
  assert.deepEqual(validateTarget({ processName: 'game.exe' }), { processName: 'game.exe' });
  assert.throws(() => validateTarget({ pid: 1, processName: 'a.exe' }), /必须且只能提供一个/);
  assert.throws(() => validateTarget({ processName: 'C:\\x\\a.exe' }), /不能包含路径/);
  assert.throws(() => validateTarget({ pid: 2 }), /有效的进程编号/);
  const h = harness(t);
  h.platform.startGame();
  await h.step(500);
  h.backend.setMonitorTarget({ processName: 'FortniteClient-Win64-Shipping.exe' });
  await h.step(500);
  assert.throws(() => h.backend.automation.start({ input: { kind: 'keyboard', code: 'Space' }, holdMs: 50, intervalMs: 100, durationSeconds: 5 }),
    err => err.code === 'AUTOMATION_TARGET_NOT_ALLOWED');
  h.backend.setMonitorTarget(null);
  assert.equal(h.backend.monitorStatus().target, null);
});

test('窗口操作互斥：并发请求按顺序执行，前一个失败不影响后一个', async t => {
  const h = harness(t);
  const order = [];
  const a = h.backend.runExclusive(async () => { order.push('a-start'); await sleep(30); order.push('a-end'); throw new Error('boom'); });
  const b = h.backend.runExclusive(async () => { order.push('b-start'); await sleep(5); order.push('b-end'); return 'ok'; });
  await assert.rejects(a, /boom/);
  assert.equal(await b, 'ok');
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
});

// ---------------------------------------------------------------- 存储与日志

test('原子写：成功后不残留临时文件，内容完整', t => {
  const dir = mkdtemp();
  t.after(() => cleanup(dir));
  const file = path.join(dir, 'x.json');
  atomicWriteJson(file, { a: 1 });
  atomicWriteJson(file, { a: 2 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 2 });
  assert.deepEqual(fs.readdirSync(dir), ['x.json']);
});

test('配置损坏：部分有效时保留有效预设，其余回退默认值，备份数量有上限', t => {
  const dir = mkdtemp();
  t.after(() => cleanup(dir));
  const file = path.join(dir, 'config.json');
  const good = { id: 'p1', name: '好预设', displayId: 'mon-a', rect: { x: 0, y: 0, width: 800, height: 600 }, activate: false };
  fs.writeFileSync(file, JSON.stringify({
    version: 1, refreshMs: 1500, sound: true, windowsNotifications: 'bad', logLevel: 'info',
    presets: [good, { id: 'p2', name: '' }],
  }));
  const store = new ConfigStore({ file });
  const config = store.get();
  assert.equal(config.presets.length, 1);
  assert.equal(config.presets[0].id, 'p1');
  assert.equal(config.sound, true);
  assert.equal(config.windowsNotifications, false);
  assert.ok(fs.readdirSync(dir).some(n => n.includes('.corrupt-')), '保留原始文件备份');

  for (let i = 0; i < 9; i += 1) {
    fs.writeFileSync(file, '{ not json');
    new ConfigStore({ file });
  }
  assert.ok(fs.readdirSync(dir).filter(n => n.includes('.corrupt-')).length <= 5);
});

test('规则数量上限为 100 条', t => {
  const dir = mkdtemp();
  t.after(() => cleanup(dir));
  const store = new RuleStore({ file: path.join(dir, 'rules.json') });
  for (const rule of store.list()) store.remove(rule.id);
  for (let i = 0; i < 100; i += 1) store.add({ kind: 'process_exit', enabled: true, threshold: null, intervalMs: 1000 });
  assert.throws(() => store.add({ kind: 'process_exit', enabled: true, threshold: null, intervalMs: 1000 }), err => err.code === 'RULE_LIMIT');
});

test('日志：批量刷盘、轮转文件数量上限、清空可选清除文件', t => {
  const dir = mkdtemp();
  t.after(() => cleanup(dir));
  const logger = new Logger({ dir, console: false, flushMs: 5000, maxFileSizeMb: 0.001, maxFilesPerDay: 3 });
  logger.info('hello');
  assert.equal(fs.readdirSync(dir).length, 0, '未到刷新时间不落盘');
  logger.flush();
  assert.equal(fs.readdirSync(dir).length, 1);

  const small = new Logger({ dir: path.join(dir, 'small'), console: false, maxFileSizeMb: 0.001, maxFilesPerDay: 3 });
  for (let i = 0; i < 400; i += 1) small.info(`line ${i} ${'x'.repeat(60)}`);
  const count = fs.readdirSync(path.join(dir, 'small')).length;
  assert.ok(count <= 3, `单日日志文件数应不超过 3，实际 ${count}`);

  small.clear({ files: true });
  assert.equal(small.list().length, 0);
  assert.equal(fs.readdirSync(path.join(dir, 'small')).length, 0);
  logger.close();
});

// ---------------------------------------------------------------- HTTP / WebSocket

async function boot(t, options = {}) {
  const dir = mkdtemp();
  const platform = new MockPlatform();
  const instance = await startServer({
    platform, dataDir: dir, port: 0, host: '127.0.0.1', autoTick: false, loggerOptions: { console: false }, ...options,
  });
  t.after(async () => { await instance.close(); cleanup(dir); });
  const base = `http://127.0.0.1:${instance.port}`;
  const req = async (method, urlPath, { headers = {}, body } = {}) => {
    const res = await fetch(base + urlPath, {
      method,
      headers: { 'X-Window-Console': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
    return { status: res.status, json };
  };
  return { instance, base, req, port: instance.port, platform, dir };
}

test('HTTP：配置访问令牌后，缺少或错误的令牌返回 401，健康检查除外', async t => {
  const h = await boot(t, { token: 'secret-token' });
  assert.equal((await h.req('GET', '/api/health')).status, 200);
  let res = await h.req('GET', '/api/rules');
  assert.equal(res.status, 401);
  assert.equal(res.json.code, 'UNAUTHORIZED');
  res = await h.req('GET', '/api/rules', { headers: { Authorization: 'Bearer wrong' } });
  assert.equal(res.status, 401);
  res = await h.req('GET', '/api/rules', { headers: { Authorization: 'Bearer secret-token' } });
  assert.equal(res.status, 200);
});

test('HTTP：监控控制与资源统计接口', async t => {
  const h = await boot(t);
  assert.equal((await h.req('GET', '/api/monitor')).json.paused, false);
  assert.equal((await h.req('POST', '/api/monitor/pause')).json.paused, true);
  assert.equal((await h.req('POST', '/api/monitor/resume')).json.paused, false);
  let res = await h.req('PUT', '/api/monitor/target', { body: { pid: 4321 } });
  assert.deepEqual(res.json.target, { pid: 4321 });
  res = await h.req('PUT', '/api/monitor/target', { body: { pid: 'x' } });
  assert.equal(res.status, 400);
  assert.equal(res.json.code, 'INVALID_TARGET');
  res = await h.req('DELETE', '/api/monitor/target');
  assert.equal(res.json.target, null);
  res = await h.req('GET', '/api/fortnite/resources/stats');
  assert.equal(res.status, 200);
  assert.ok('system' in res.json && 'samples' in res.json);
});

test('HTTP：权限不足与窗口操作失败使用一致的 4xx 错误码', async t => {
  const h = await boot(t);
  h.platform.startGame();
  await h.instance.backend.tick();
  const original = h.platform.minimizeWindow.bind(h.platform);
  const { AppError } = await import('../src/core/errors.mjs');
  h.platform.minimizeWindow = async () => { throw new AppError(403, 'ACCESS_DENIED', '权限不足'); };
  let res = await h.req('POST', '/api/window/minimize', { body: {} });
  assert.equal(res.status, 403);
  assert.equal(res.json.code, 'ACCESS_DENIED');
  h.platform.minimizeWindow = async () => { throw new Error('底层失败'); };
  res = await h.req('POST', '/api/window/minimize', { body: {} });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'WINDOW_OPERATION_FAILED');
  h.platform.minimizeWindow = original;
});

test('WebSocket：令牌、Host 校验与连接数上限', async t => {
  const h = await boot(t, { token: 'tok' });
  const url = `ws://127.0.0.1:${h.port}/api/events`;
  const status = options => new Promise(resolve => {
    const ws = new WebSocket(options.url || url, { origin: 'game-console://app', headers: options.headers });
    ws.on('unexpected-response', (req, res) => { resolve(res.statusCode); res.resume(); });
    ws.on('open', () => { resolve(101); ws.close(); });
    ws.on('error', () => resolve('error'));
  });
  assert.equal(await status({}), 401);
  assert.equal(await status({ url: `${url}?token=bad` }), 401);
  assert.equal(await status({ url: `${url}?token=tok` }), 101);
  assert.equal(await status({ headers: { Authorization: 'Bearer tok' } }), 101);
  assert.equal(await status({ headers: { Authorization: 'Bearer tok', Host: 'evil.example' } }), 403);
});

test('WebSocket：超过连接数上限返回 503，断开后释放名额', async t => {
  const dir = mkdtemp();
  const platform = new MockPlatform();
  const instance = await startServer({ platform, dataDir: dir, port: 0, host: '127.0.0.1', autoTick: false, loggerOptions: { console: false } });
  const { attachWebSocket } = await import('../src/ws.mjs');
  t.after(async () => { await instance.close(); cleanup(dir); });
  // 另挂一个只允许 2 个连接的 WebSocket 服务，验证上限逻辑
  const http = await import('node:http');
  const server = http.createServer();
  const limited = attachWebSocket(server, instance.backend, { maxClients: 2 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { limited.close(); server.close(); });
  const url = `ws://127.0.0.1:${server.address().port}/api/events`;
  const open = () => new Promise(resolve => {
    const ws = new WebSocket(url, { origin: 'game-console://app' });
    ws.on('open', () => resolve({ ws, code: 101 }));
    ws.on('unexpected-response', (req, res) => { res.resume(); resolve({ ws, code: res.statusCode }); });
    ws.on('error', () => resolve({ ws, code: 'error' }));
  });
  const a = await open();
  const b = await open();
  const c = await open();
  assert.deepEqual([a.code, b.code, c.code], [101, 101, 503]);
  a.ws.close();
  await sleep(100);
  const d = await open();
  assert.equal(d.code, 101);
  b.ws.close(); d.ws.close();
});

// ---------------------------------------------------------------- Win32 平台（仅 Windows，只读调用）

test('Win32Platform 冒烟：只读接口可用，句柄判断与错误归因正确', { skip: process.platform !== 'win32' }, async t => {
  const { Win32Platform, isInvalidHandle } = await import('../src/platform/win32.mjs');
  assert.equal(isInvalidHandle(0), true);
  assert.equal(isInvalidHandle(0xffffffffffffffffn), true);
  assert.equal(isInvalidHandle(0xffffffff), true);
  assert.equal(isInvalidHandle(1234), false);
  assert.equal(isInvalidHandle(1234n), false);

  const platform = new Win32Platform();
  t.after(() => platform.dispose());
  assert.ok(Array.isArray(platform.findProcesses()));
  assert.ok(Array.isArray(platform.findProcesses({ processName: 'explorer.exe' })));
  const displays = platform.listDisplays();
  assert.ok(displays.length >= 1 && displays.every(d => d.workArea.width > 0));
  assert.ok(Array.isArray(platform.listDevices()));
  assert.equal(platform.isWindowValid(0x12345), false);
  assert.equal(typeof platform.sampleSystemMemoryMiB(), 'number');
  const fg = platform.getForeground();
  assert.ok(fg === null || (typeof fg.hwnd !== 'undefined' && typeof fg.processName === 'string'));
  // 无效窗口的失败应归因为 409/403，而不是 500
  const error = platform.explainFailure(0x12345, '测试', 1400);
  assert.ok([403, 409].includes(error.status));
  assert.equal(platform.explainFailure(0x12345, '测试', 5).code, 'ACCESS_DENIED');
  await assert.rejects(platform.minimizeWindow(0x12345), err => err.status === 404);
  // 后台输入只通过窗口消息；平台对象不含任何全局输入接口
  assert.equal(typeof platform.sendInput, 'undefined');
});
