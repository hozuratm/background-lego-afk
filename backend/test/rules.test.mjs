import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRule, RuleEngine } from '../src/core/rules.mjs';

const baseRule = (kind, threshold, intervalMs = 1000) => ({ id: `r-${kind}`, kind, enabled: true, threshold, intervalMs });

const baseState = () => ({
  at: 1000,
  process: { running: true, pid: 10, startedAt: new Date(0).toISOString(), pids: [10] },
  window: {
    hwnd: 100, title: 'Fortnite', rect: { x: 0, y: 0, width: 800, height: 600 }, displayId: 'mon-a',
    minimized: false, focused: true, responsive: true, topmost: false, blurSince: null,
  },
  foreground: { hwnd: 100, pid: 10, title: 'Fortnite', isFortnite: true },
  system: { cpuPercent: 10, memoryMiB: 1000, gpuPercent: 10 },
  game: { cpuPercent: 10, memoryMiB: 1000, gpuPercent: 10 },
  displays: [],
  devices: [
    { id: 'xinput-0', kind: 'controller', name: 'Xbox 手柄 1', connected: true, batteryPercent: 80 },
  ],
});

test('process_exit：运行→退出时触发一次，初始未运行不触发', () => {
  const rule = baseRule('process_exit', null);
  const rt = {};
  const state = baseState();
  assert.equal(evaluateRule(rule, rt, state, 1000), null);
  state.process.running = false;
  const first = evaluateRule(rule, rt, state, 2000);
  assert.equal(first.severity, 'error');
  assert.match(first.message, /进程已退出/);
  assert.equal(evaluateRule(rule, rt, state, 3000), null);

  const fresh = {};
  const idle = baseState();
  idle.process.running = false;
  assert.equal(evaluateRule(rule, fresh, idle, 1000), null);
  idle.process.running = true;
  assert.equal(evaluateRule(rule, fresh, idle, 2000), null);
  idle.process.running = false;
  assert.ok(evaluateRule(rule, fresh, idle, 3000));
});

test('window_hung：无响应边沿触发并在恢复后重新武装', () => {
  const rule = baseRule('window_hung', null);
  const rt = {};
  const state = baseState();
  assert.equal(evaluateRule(rule, rt, state, 1000), null);
  state.window.responsive = false;
  const first = evaluateRule(rule, rt, state, 2000);
  assert.equal(first.severity, 'error');
  assert.match(first.message, /无响应/);
  assert.equal(evaluateRule(rule, rt, state, 3000), null);
  state.window.responsive = true;
  assert.equal(evaluateRule(rule, rt, state, 4000), null);
  state.window.responsive = false;
  assert.ok(evaluateRule(rule, rt, state, 5000));
  state.window.responsive = null;
  assert.equal(evaluateRule(rule, rt, state, 6000), null);
  state.window.responsive = false;
  assert.ok(evaluateRule(rule, rt, state, 7000));
  state.window = null;
  assert.equal(evaluateRule(rule, rt, state, 8000), null);
});

test('window_blur：达到阈值后提醒一次，聚焦或窗口消失后重新武装', () => {
  const rule = baseRule('window_blur', 60);
  const rt = {};
  const state = baseState();
  state.window.focused = false;
  state.foreground = { hwnd: 9, pid: 9, title: '其他游戏', isFortnite: false };
  state.window.blurSince = 10_000;
  assert.equal(evaluateRule(rule, rt, state, 69_999), null);
  const first = evaluateRule(rule, rt, state, 70_000);
  assert.equal(first.severity, 'warn');
  assert.match(first.message, /持续失焦 60 秒/);
  assert.equal(evaluateRule(rule, rt, state, 130_000), null);
  state.window.focused = true;
  state.window.blurSince = null;
  assert.equal(evaluateRule(rule, rt, state, 140_000), null);
  state.window.focused = false;
  state.window.blurSince = 150_000;
  assert.equal(evaluateRule(rule, rt, state, 200_000), null);
  assert.ok(evaluateRule(rule, rt, state, 210_000));
  state.window = null;
  assert.equal(evaluateRule(rule, rt, state, 220_000), null);
});

test('window_blur：规则首次评估时已失焦超过阈值会提醒', () => {
  const rule = baseRule('window_blur', 30);
  const rt = {};
  const state = baseState();
  state.window.focused = false;
  state.window.blurSince = 1000;
  assert.ok(evaluateRule(rule, rt, state, 40_000));
});

test('cpu_high：严格大于阈值触发，回落后重新武装', () => {
  const rule = baseRule('cpu_high', 60);
  const rt = {};
  const state = baseState();
  state.game.cpuPercent = 60;
  assert.equal(evaluateRule(rule, rt, state, 1000), null);
  state.game.cpuPercent = 60.1;
  const hit = evaluateRule(rule, rt, state, 2000);
  assert.equal(hit.severity, 'warn');
  assert.equal(hit.message, '堡垒之夜 CPU 占用 60.1% 超过阈值 60%');
  assert.equal(evaluateRule(rule, rt, state, 3000), null);
  state.game.cpuPercent = 30;
  assert.equal(evaluateRule(rule, rt, state, 4000), null);
  state.game.cpuPercent = 80;
  assert.ok(evaluateRule(rule, rt, state, 5000));
  state.process.running = false;
  state.game = null;
  assert.equal(evaluateRule(rule, rt, state, 6000), null);
});

test('memory_high 与 gpu_high：阈值判断、null 不触发且不崩溃', () => {
  const memRule = baseRule('memory_high', 4096);
  const memRt = {};
  const state = baseState();
  state.game.memoryMiB = 4096;
  assert.equal(evaluateRule(memRule, memRt, state, 1000), null);
  state.game.memoryMiB = 5000;
  const memHit = evaluateRule(memRule, memRt, state, 2000);
  assert.match(memHit.message, /内存占用 5000 MiB 超过阈值 4096 MiB/);

  const gpuRule = baseRule('gpu_high', 50);
  const gpuRt = {};
  state.game.gpuPercent = null;
  assert.equal(evaluateRule(gpuRule, gpuRt, state, 1000), null);
  assert.equal(evaluateRule(gpuRule, gpuRt, state, 2000), null);
  state.game.gpuPercent = 75.5;
  const gpuHit = evaluateRule(gpuRule, gpuRt, state, 3000);
  assert.match(gpuHit.message, /GPU 占用 75\.5% 超过阈值 50%/);
  assert.equal(evaluateRule(gpuRule, gpuRt, state, 4000), null);
});

test('controller_disconnect：基线建立后单个与多个手柄断开都会提醒', () => {
  const rule = baseRule('controller_disconnect', null);
  const rt = {};
  const state = baseState();
  // 第一次评估仅建立基线
  assert.equal(evaluateRule(rule, rt, state, 1000), null);
  state.devices = [];
  const single = evaluateRule(rule, rt, state, 2000);
  assert.equal(single.severity, 'warn');
  assert.match(single.message, /手柄「Xbox 手柄 1」已断开连接/);
  assert.equal(evaluateRule(rule, rt, state, 3000), null);

  state.devices = [
    { id: 'a', kind: 'controller', name: '手柄 A', connected: true },
    { id: 'b', kind: 'controller', name: '手柄 B', connected: true },
  ];
  assert.equal(evaluateRule(rule, rt, state, 4000), null);
  state.devices = [{ id: 'a', kind: 'controller', name: '手柄 A', connected: true }];
  const second = evaluateRule(rule, rt, state, 5000);
  assert.match(second.message, /手柄「手柄 B」已断开连接/);
  state.devices = [
    { id: 'a', kind: 'controller', name: '手柄 A', connected: true },
    { id: 'b', kind: 'controller', name: '手柄 B', connected: true },
  ];
  assert.equal(evaluateRule(rule, rt, state, 5500), null);
  state.devices = [];
  const both = evaluateRule(rule, rt, state, 6000);
  assert.match(both.message, /2 个手柄已断开连接：手柄 A、手柄 B/);

  // 已断开（connected:false）的设备不视为在用
  state.devices = [{ id: 'c', kind: 'controller', name: '手柄 C', connected: true }];
  evaluateRule(rule, rt, state, 7000);
  state.devices = [{ id: 'c', kind: 'controller', name: '手柄 C', connected: false }];
  assert.match(evaluateRule(rule, rt, state, 8000).message, /手柄 C/);
});

test('RuleEngine 按规则 intervalMs 调度并隔离各规则状态', () => {
  let now = 0;
  const rules = [
    { id: 'a', kind: 'memory_high', enabled: true, threshold: 500, intervalMs: 1000, cooldownMs: 0 },
    { id: 'b', kind: 'cpu_high', enabled: true, threshold: 50, intervalMs: 3000 },
  ];
  const store = { list: () => rules.map(r => ({ ...r })) };
  const monitor = { state: baseState() };
  const notices = [];
  const engine = new RuleEngine({ ruleStore: store, monitor, onNotice: n => notices.push(n), now: () => new Date(now) });
  monitor.state.at = 1000;
  monitor.state.game.memoryMiB = 100;

  engine.check(0); // 建立基线：a 内存低于阈值，b 10%
  assert.equal(engine.lastEval.get('a'), 0);
  assert.equal(engine.lastEval.get('b'), 0);
  monitor.state.game.memoryMiB = 1000;
  engine.check(500); // a 间隔 1000 未到；b 未到
  assert.equal(notices.length, 0);
  engine.check(1000); // a 触发
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'memory_high');
  engine.check(1500); // a 未到下次
  assert.equal(notices.length, 1);
  engine.check(3000);
  assert.equal(notices.length, 1);
});

test('RuleEngine：禁用规则会重置运行时状态，重新启用后不补发旧事件', () => {
  const rules = [{ id: 'a', kind: 'process_exit', enabled: true, threshold: null, intervalMs: 500 }];
  const store = { list: () => rules.map(r => ({ ...r })) };
  const monitor = { state: baseState() };
  const notices = [];
  const engine = new RuleEngine({ ruleStore: store, monitor, onNotice: n => notices.push(n), now: () => new Date(0) });
  monitor.state.at = 1;
  engine.check(0); // 基线：运行中
  rules[0].enabled = false;
  engine.check(500); // 禁用 → 重置
  monitor.state.process.running = false;
  engine.check(1000); // 仍禁用
  assert.equal(notices.length, 0);
  rules[0].enabled = true;
  engine.check(1500); // 重新建立基线（已退出），不应补发
  assert.equal(notices.length, 0);
  monitor.state.process.running = true;
  engine.check(2000);
  monitor.state.process.running = false;
  engine.check(2500);
  assert.equal(notices.length, 1);
});
