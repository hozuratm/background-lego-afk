import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Backend } from '../src/app.mjs';
import { MockPlatform } from './helpers/mock-platform.mjs';
import { computeInputForeground } from '../src/app.mjs';

function createHarness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwc-int-'));
  const clock = {
    t: Date.parse('2026-12-15T06:00:00.000Z'),
    now() { return new Date(this.t); },
    advance(ms) { this.t += ms; },
  };
  const platform = new MockPlatform({ clock });
  const backend = new Backend({
    platform, dataDir: dir, now: () => clock.now(), autoTick: false, loggerOptions: { console: false },
  });
  const events = [];
  const original = backend.bus.emit.bind(backend.bus);
  backend.bus.emit = (type, extra) => { const ev = original(type, extra); events.push(ev); return ev; };
  for (const rule of backend.listRules()) backend.deleteRule(rule.id);
  const step = async (ms = 500) => { clock.advance(ms); await backend.tick(); };
  t.after(() => {
    backend.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { dir, clock, platform, backend, events, step };
}

test('集成：模拟进程启动与退出，触发 process_exit 提醒与事件', async t => {
  const h = createHarness(t);
  h.backend.addRule({ kind: 'process_exit', enabled: true, threshold: null, intervalMs: 500 });
  await h.step(500);
  assert.equal(h.backend.monitor.state.process.running, false);
  assert.equal(h.backend.notices.list().length, 0);

  h.platform.startGame();
  await h.step(500);
  const state = h.backend.monitor.state;
  assert.equal(state.process.running, true);
  assert.equal(state.process.pid, 4242);
  assert.equal(state.window.focused, true);
  assert.equal(h.backend.notices.list().length, 0, '启动不应触发退出提醒');

  h.platform.exitGame();
  await h.step(500);
  assert.equal(h.backend.monitor.state.process.running, false);
  assert.equal(h.backend.monitor.state.window, null);
  assert.equal(h.backend.monitor.state.game, null);
  const notices = h.backend.notices.list();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'process_exit');
  assert.equal(notices[0].severity, 'error');
  assert.match(notices[0].message, /进程已退出/);

  const exitEvents = h.events.filter(e => e.type === 'process_exit');
  assert.equal(exitEvents.length, 1);
  assert.equal(exitEvents[0].version, 1);
  assert.equal(exitEvents[0].notice.id, notices[0].id);
  const notifyEvents = h.events.filter(e => e.type === 'notification');
  assert.equal(notifyEvents.length, 1);

  // 不重复提醒
  await h.step(1000);
  assert.equal(h.backend.notices.list().length, 1);

  const messages = h.backend.logger.list({ limit: 100 }).map(l => l.message);
  assert.ok(messages.some(m => m.includes('堡垒之夜进程已启动')));
  assert.ok(messages.some(m => m.includes('堡垒之夜进程已退出')));
  assert.ok(messages.some(m => m.includes('已找到堡垒之夜窗口')));
  assert.ok(messages.some(m => m.includes('堡垒之夜窗口已丢失')));
});

test('集成：模拟窗口最小化/恢复、前台切换与失焦提醒', async t => {
  const h = createHarness(t);
  h.backend.addRule({ kind: 'window_blur', enabled: true, threshold: 10, intervalMs: 500, cooldownMs: 0 });
  h.platform.startGame();
  await h.step(500);
  assert.equal(h.backend.monitor.state.window.minimized, false);
  assert.equal(h.backend.monitor.state.window.focused, true);
  assert.equal(h.backend.monitor.state.foreground.isFortnite, true);
  assert.deepEqual(computeInputForeground(h.backend.monitor.state), { possibleConflict: false, message: null });

  // 最小化 → 失焦开始
  await h.platform.minimizeWindow(h.backend.monitor.state.window.hwnd);
  await h.step(500);
  assert.equal(h.backend.monitor.state.window.minimized, true);
  assert.equal(h.backend.monitor.state.window.focused, false);
  assert.equal(h.backend.monitor.state.foreground.isFortnite, false);
  assert.equal(typeof h.backend.monitor.state.window.blurSince, 'number');
  const input = computeInputForeground(h.backend.monitor.state);
  assert.equal(input.possibleConflict, true);
  assert.match(input.message, /最小化/);

  // 恢复但焦点仍在其他窗口
  await h.platform.restoreWindow(h.backend.monitor.state.window.hwnd);
  h.platform.focusOther('其他游戏');
  await h.step(500);
  assert.equal(h.backend.monitor.state.window.minimized, false);
  assert.equal(h.backend.monitor.state.window.focused, false);
  assert.equal(h.backend.monitor.state.foreground.title, 'other-game.exe');
  const conflict = computeInputForeground(h.backend.monitor.state);
  assert.equal(conflict.possibleConflict, true);
  assert.match(conflict.message, /other-game\.exe.*无法接收手柄输入/);

  // 失焦未达阈值不提醒
  await h.step(8000);
  assert.equal(h.backend.notices.list().length, 0);
  // 达到 10 秒阈值后提醒一次
  await h.step(2000);
  const notices = h.backend.notices.list();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'window_blur');
  assert.equal(notices[0].severity, 'warn');
  assert.match(notices[0].message, /持续失焦 10 秒/);
  await h.step(2000);
  assert.equal(h.backend.notices.list().length, 1, '持续失焦不重复提醒');

  // 恢复焦点后重新武装
  h.platform.focusGame();
  await h.step(500);
  assert.equal(h.backend.monitor.state.window.focused, true);
  assert.equal(h.backend.monitor.state.window.blurSince, null);
  assert.equal(h.backend.monitor.state.foreground.isFortnite, true);
  h.platform.focusOther('其他游戏');
  await h.step(500);
  await h.step(10_000);
  assert.equal(h.backend.notices.list().length, 2);

  // 窗口无响应
  h.backend.addRule({ kind: 'window_hung', enabled: true, threshold: null, intervalMs: 500, cooldownMs: 0 });
  await h.step(500);
  h.platform.window.responsive = false;
  await h.step(500);
  assert.equal(h.backend.notices.list()[0].kind, 'window_hung');
  assert.equal(h.backend.notices.list()[0].severity, 'error');
  await h.step(1000);
  assert.equal(h.backend.notices.list().filter(n => n.kind === 'window_hung').length, 1);
  h.platform.window.responsive = true;
  await h.step(500);
  h.platform.window.responsive = false;
  await h.step(500);
  assert.equal(h.backend.notices.list().filter(n => n.kind === 'window_hung').length, 2);
});

test('集成：模拟资源阈值触发（CPU/内存/GPU）', async t => {
  const h = createHarness(t);
  h.backend.addRule({ kind: 'cpu_high', enabled: true, threshold: 60, intervalMs: 500, cooldownMs: 0 });
  h.backend.addRule({ kind: 'memory_high', enabled: true, threshold: 4096, intervalMs: 500, cooldownMs: 0 });
  h.backend.addRule({ kind: 'gpu_high', enabled: true, threshold: 50, intervalMs: 500, cooldownMs: 0 });
  h.platform.gameResources = { cpuPercent: 20, memoryMiB: 3000, gpuPercent: 10 };
  h.platform.startGame();
  await h.step(500);
  assert.equal(h.backend.notices.list().length, 0);
  assert.equal(h.backend.monitor.state.system.cpuPercent, 10);
  assert.equal(h.backend.monitor.state.game.cpuPercent, 20);

  h.platform.gameResources = { cpuPercent: 75, memoryMiB: 5000, gpuPercent: 70 };
  await h.step(500);
  const kinds = h.backend.notices.list().map(n => n.kind).sort();
  assert.deepEqual(kinds, ['cpu_high', 'gpu_high', 'memory_high']);
  const byKind = Object.fromEntries(h.backend.notices.list().map(n => [n.kind, n]));
  assert.match(byKind.cpu_high.message, /CPU 占用 75% 超过阈值 60%/);
  assert.match(byKind.memory_high.message, /内存占用 5000 MiB 超过阈值 4096 MiB/);
  assert.match(byKind.gpu_high.message, /GPU 占用 70% 超过阈值 50%/);
  assert.ok(h.events.some(e => e.type === 'cpu_high' && e.notice));
  assert.ok(h.events.some(e => e.type === 'gpu_high' && e.notice));

  await h.step(500);
  assert.equal(h.backend.notices.list().length, 3, '持续超阈值不重复提醒');

  // GPU 数据不可用时只返回 null，不触发 gpu_high，也不影响其他规则
  h.platform.gameResources = { cpuPercent: 20, memoryMiB: 3000, gpuPercent: null };
  await h.step(500);
  h.platform.gameResources = { cpuPercent: 80, memoryMiB: 3000, gpuPercent: null };
  await h.step(500);
  assert.equal(h.backend.notices.list().length, 4);
  assert.equal(h.backend.notices.list()[0].kind, 'cpu_high');
  assert.equal(h.backend.monitor.state.game.gpuPercent, null);

  // 历史数据缓存（倒序）
  const history = h.backend.resourceHistory(10);
  assert.ok(history.length >= 5 && history.length <= 10);
  assert.ok(Date.parse(history[0].at) >= Date.parse(history[1].at));
  assert.ok('system' in history[0] && 'game' in history[0]);
});

test('集成：模拟手柄连接和断开触发 controller_disconnect', async t => {
  const h = createHarness(t);
  h.backend.addRule({ kind: 'controller_disconnect', enabled: true, threshold: null, intervalMs: 500, cooldownMs: 0 });
  h.platform.startGame();
  await h.step(500); // 建立基线（手柄已连接）
  assert.equal(h.backend.monitor.state.devices.filter(d => d.kind === 'controller').length, 1);
  assert.equal(h.backend.notices.list().length, 0);

  h.platform.removeDevice('xinput-0');
  await h.step(500);
  const notices = h.backend.notices.list();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'controller_disconnect');
  assert.equal(notices[0].severity, 'warn');
  assert.match(notices[0].message, /Xbox 手柄 1.*已断开连接/);
  await h.step(1000);
  assert.equal(h.backend.notices.list().length, 1);

  h.platform.addDevice({ id: 'xinput-0', kind: 'controller', name: 'Xbox 手柄 1', connected: true, batteryPercent: 80 });
  await h.step(500);
  h.platform.removeDevice('xinput-0');
  await h.step(500);
  assert.equal(h.backend.notices.list().length, 2);
  assert.equal(h.backend.monitor.state.devices.filter(d => d.kind === 'controller').length, 0);
});

test('集成：通知配置（系统通知与声音）与提醒历史', async t => {
  const h = createHarness(t);
  h.platform.startGame();
  await h.step(500);
  const notice = h.backend.notices.create({ kind: 'window_blur', severity: 'warn', message: '测试提醒' });
  assert.equal(h.platform.notifications.length, 0, '默认关闭系统通知');
  assert.equal(h.platform.sounds, 0);
  h.backend.saveConfig({
    ...h.backend.getConfig(), sound: true, windowsNotifications: true, logLevel: 'info',
  });
  const second = h.backend.notices.create({ kind: 'cpu_high', severity: 'warn', message: '第二条提醒' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(h.platform.sounds, 1);
  assert.equal(h.platform.notifications.length, 1);
  assert.equal(h.platform.notifications[0].message, '第二条提醒');
  const list = h.backend.notices.list(1);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, second.id);
  assert.equal(list[0].at, '2026-12-15T06:00:00.500Z');
  assert.equal(h.events.filter(e => e.type === 'notification').length, 2);
  assert.ok(h.events.some(e => e.type === 'window_blur' && e.notice.id === notice.id));
  assert.ok(h.backend.getConfig().logLevel === 'info');
});

test('集成：设备枚举失败时保留上一次设备数据', async t => {
  const h = createHarness(t);
  h.platform.startGame();
  await h.step(500);
  assert.equal(h.backend.monitor.state.devices.length, 3);
  const original = h.platform.listDevices.bind(h.platform);
  h.platform.listDevices = () => { throw new Error('枚举失败'); };
  await h.step(500);
  assert.equal(h.backend.monitor.state.devices.length, 3, '应保留之前的设备数据');
  assert.equal(h.backend.monitor.state.window.focused, true, '其他数据不受影响');
  h.platform.listDevices = original;
  await h.step(500);
  assert.equal(h.backend.monitor.state.devices.length, 3);
});
