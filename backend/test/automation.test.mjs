import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Backend } from '../src/app.mjs';
import { MockPlatform } from './helpers/mock-platform.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const keyboard = (overrides = {}) => ({
  input: { kind: 'keyboard', code: 'Space' }, holdMs: 50, intervalMs: 80, durationSeconds: 5, ...overrides,
});

async function setup(t, platformOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwc-auto-'));
  const platform = new MockPlatform(platformOptions);
  const backend = new Backend({ platform, dataDir: dir, autoTick: false, loggerOptions: { console: false } });
  const events = [];
  const original = backend.bus.emit.bind(backend.bus);
  backend.bus.emit = (type, extra) => { const ev = original(type, extra); events.push(ev); return ev; };
  t.after(() => {
    try { backend.automation.shutdown(); } catch { /* ignore */ }
    backend.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await backend.tick();
  return { backend, platform, events, dir };
}

test('任务状态：无目标或平台不支持时 supported=false 并提供说明', async t => {
  const { backend, platform } = await setup(t);
  const idle = backend.automation.status();
  assert.deepEqual(idle, { supported: false, state: 'idle', runId: null, message: '未检测到堡垒之夜窗口', endsAt: null });
  await assert.rejects(async () => backend.automation.start(keyboard()), err => err.status === 404 && err.code === 'TARGET_NOT_FOUND');

  platform.startGame();
  await backend.tick();
  const ready = backend.automation.status();
  assert.equal(ready.supported, true);
  assert.equal(ready.state, 'idle');
  assert.equal(ready.runId, null);
  assert.equal(ready.endsAt, null);

  await assert.rejects(async () => backend.automation.start(keyboard({ holdMs: 10 })), err => err.status === 400 && err.code === 'INVALID_AUTOMATION');
  await assert.rejects(async () => backend.automation.start({
    input: { kind: 'stick', side: 'left', x: 0.4, y: 0 }, holdMs: 50, intervalMs: 80, durationSeconds: 5,
  }), err => err.status === 400 && err.code === 'UNSUPPORTED_INPUT');
});

test('平台不支持后台输入时拒绝启动', async t => {
  const { backend, platform } = await setup(t, { supportsBackground: false });
  platform.startGame();
  await backend.tick();
  const status = backend.automation.status();
  assert.equal(status.supported, false);
  assert.match(status.message, /不支持后台输入/);
  await assert.rejects(async () => backend.automation.start(keyboard()), err => err.code === 'UNSUPPORTED_BACKGROUND_INPUT');
});

test('键盘任务：启动、重复启动冲突、按键循环、停止释放与事件推送', async t => {
  const { backend, platform, events } = await setup(t);
  const win = platform.startGame();
  await backend.tick();

  const started = backend.automation.start(keyboard());
  assert.equal(started.supported, true);
  assert.equal(started.state, 'running');
  assert.match(started.runId, /^run-/);
  assert.equal(started.message, '后台任务运行中');
  assert.ok(Date.parse(started.endsAt) > Date.now() + 4000);
  assert.equal(platform.actions[0].type, 'keyDown');
  assert.equal(platform.actions[0].code, 'Space');
  assert.equal(platform.actions[0].hwnd, win.hwnd);

  await assert.rejects(async () => backend.automation.start(keyboard()), err => err.status === 409 && err.code === 'AUTOMATION_RUNNING');

  await sleep(130);
  const downs = platform.actions.filter(a => a.type === 'keyDown');
  const ups = platform.actions.filter(a => a.type === 'keyUp');
  assert.ok(downs.length >= 2, `应有至少两次按下，实际 ${downs.length}`);
  assert.ok(ups.length >= 1, '应至少释放一次按键');
  assert.ok(platform.actions.every(a => a.hwnd === win.hwnd));
  assert.ok(events.some(e => e.type === 'automation_changed'));

  await assert.rejects(async () => backend.automation.stop('run-other'), err => err.status === 409 && err.code === 'RUN_MISMATCH');
  assert.equal(backend.automation.status().state, 'running');

  const stopped = backend.automation.stop(started.runId);
  assert.deepEqual(
    { state: stopped.state, runId: stopped.runId, endsAt: stopped.endsAt, message: stopped.message },
    { state: 'idle', runId: null, endsAt: null, message: '已停止' },
  );
  assert.equal(platform.actions[platform.actions.length - 1].type, 'keyUp');
  assert.equal(platform.actions[platform.actions.length - 1].code, 'Space');
  const countAfterStop = platform.actions.length;
  await sleep(180);
  assert.equal(platform.actions.length, countAfterStop, '停止后不应再投递按键');

  const changedBefore = events.filter(e => e.type === 'automation_changed').length;
  const again = backend.automation.stop(started.runId);
  assert.equal(again.state, 'idle');
  assert.equal(events.filter(e => e.type === 'automation_changed').length, changedBefore, '幂等停止不应重复推送事件');
  await assert.rejects(async () => backend.automation.stop('run-unknown'), err => err.status === 409);
  await assert.rejects(async () => backend.automation.stop(''), err => err.status === 400 && err.code === 'INVALID_RUN_ID');
});

test('任务到期：自动结束并释放按键，状态变为 idle', async t => {
  const { backend, platform, events } = await setup(t);
  platform.startGame();
  await backend.tick();
  backend.automation.start(keyboard({ intervalMs: 100, durationSeconds: 1 }));
  await sleep(1180);
  const status = backend.automation.status();
  assert.equal(status.state, 'idle');
  assert.equal(status.runId, null);
  assert.equal(status.endsAt, null);
  assert.equal(status.message, '已达到运行时限');
  assert.equal(platform.actions[platform.actions.length - 1].type, 'keyUp');
  const after = platform.actions.length;
  await sleep(150);
  assert.equal(platform.actions.length, after);
  assert.ok(events.filter(e => e.type === 'automation_changed').length >= 2);
});

test('目标退出或窗口变更时自动取消任务并释放按键', async t => {
  const { backend, platform } = await setup(t);
  platform.startGame();
  await backend.tick();
  const run = backend.automation.start(keyboard({ durationSeconds: 10 }));
  platform.exitGame();
  await backend.tick();
  let status = backend.automation.status();
  assert.equal(status.state, 'error');
  assert.equal(status.runId, null);
  assert.equal(status.endsAt, null);
  assert.match(status.message, /目标窗口已关闭或变更/);
  assert.equal(status.supported, false);
  assert.equal(platform.actions[platform.actions.length - 1].type, 'keyUp');

  platform.startGame();
  await backend.tick();
  const run2 = backend.automation.start(keyboard({ durationSeconds: 10 }));
  assert.notEqual(run2.runId, run.runId);
  // 窗口句柄变更（重建窗口）同样取消任务
  platform.startGame({ hwnd: 7777 });
  // 窗口枚举偶发失败有 3 次检查的宽限，连续丢失才取消
  await backend.tick();
  assert.equal(backend.automation.status().state, 'running', '第 1 次丢失仍在宽限内');
  await backend.tick();
  await backend.tick();
  status = backend.automation.status();
  assert.equal(status.state, 'error');
  assert.match(status.message, /目标窗口已关闭或变更/);
  assert.equal(platform.actions.filter(a => a.type === 'keyUp').length >= 2, true);
});

test('按键投递失败时任务进入 error 且可重新启动', async t => {
  const { backend, platform } = await setup(t);
  platform.startGame();
  await backend.tick();
  platform.failNextKeyDown = true;
  await assert.rejects(async () => backend.automation.start(keyboard()), err => err.status === 409 && err.code === 'INPUT_DELIVERY_FAILED');
  const status = backend.automation.status();
  assert.equal(status.state, 'error');
  assert.equal(status.runId, null);
  assert.match(status.message, /输入投递失败/);

  const started = backend.automation.start(keyboard());
  assert.equal(started.state, 'running');
  backend.automation.shutdown();
  assert.equal(backend.automation.status().state, 'idle');
  assert.equal(platform.actions[platform.actions.length - 1].type, 'keyUp');
});

test('左右交替模式：先左后右各保持设定时间并循环，停止时释放按键', async t => {
  const { backend, platform } = await setup(t);
  platform.startGame();
  await backend.tick();
  const profile = {
    input: { kind: 'alternate', leftCode: 'KeyA', rightCode: 'KeyD' },
    holdMs: 250, intervalMs: 350, durationSeconds: 10,
  };
  const waitFor = async (predicate, label, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await sleep(15);
    }
    assert.fail('等待超时：' + label + '，实际 ' + JSON.stringify(platform.actions.map(a => a.type + ':' + (a.code || ''))));
  };
  const run = backend.automation.start(profile);
  assert.equal(run.state, 'running');
  await waitFor(() => platform.actions.length >= 1, '首次按下');
  assert.deepEqual([platform.actions[0].type, platform.actions[0].code], ['keyDown', 'KeyA'], '应先向左');
  await waitFor(() => platform.actions.length >= 2, '左方向松开');
  assert.deepEqual([platform.actions[1].type, platform.actions[1].code], ['keyUp', 'KeyA']);
  assert.ok(platform.actions[1].at - platform.actions[0].at >= 200, '左方向应保持约 250 ms');
  await waitFor(() => platform.actions.length >= 3, '切换到右方向');
  assert.deepEqual([platform.actions[2].type, platform.actions[2].code], ['keyDown', 'KeyD']);
  assert.ok(platform.actions[2].at - platform.actions[1].at >= 50, '左右切换之间应松开一段时间');
  await waitFor(() => platform.actions.length >= 5, '再切回左方向');
  assert.deepEqual(platform.actions.slice(3, 5).map(a => a.type + ':' + a.code), ['keyUp:KeyD', 'keyDown:KeyA']);
  assert.match(backend.automation.status().message, /后台任务运行中/);
  backend.automation.stop(run.runId);
  const last = platform.actions[platform.actions.length - 1];
  assert.equal(last.type, 'keyUp');
  assert.ok(['KeyA', 'KeyD'].includes(last.code), '停止时应释放当前方向按键');
});

test('多键循环模式：按左→右→前→后→空格的顺序交替并循环，停止时释放按键', async t => {
  const { backend, platform } = await setup(t);
  platform.startGame();
  await backend.tick();
  const profile = {
    input: { kind: 'cycle', codes: ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'Space'] },
    holdMs: 120, intervalMs: 200, durationSeconds: 10,
  };
  const waitFor = async (predicate, label, timeoutMs = 6000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await sleep(15);
    }
    assert.fail('等待超时：' + label + '，实际 ' + JSON.stringify(platform.actions.map(a => a.type + ':' + (a.code || ''))));
  };
  const run = backend.automation.start(profile);
  assert.equal(run.state, 'running');
  await waitFor(() => platform.actions.length >= 11, '完成一轮并回到第一个按键');
  const seq = platform.actions.slice(0, 11).map(a => a.type + ':' + a.code);
  assert.deepEqual(seq, [
    'keyDown:KeyA', 'keyUp:KeyA',
    'keyDown:KeyD', 'keyUp:KeyD',
    'keyDown:KeyW', 'keyUp:KeyW',
    'keyDown:KeyS', 'keyUp:KeyS',
    'keyDown:Space', 'keyUp:Space',
    'keyDown:KeyA',
  ]);
  assert.ok(platform.actions.every(a => a.hwnd === platform.window.hwnd));
  backend.automation.stop(run.runId);
  const last = platform.actions[platform.actions.length - 1];
  assert.equal(last.type, 'keyUp');
  assert.ok(profile.input.codes.includes(last.code), '停止时应释放当前按下的按键');
});

test('键盘鼠标操作模式：10 次左键后按一次空格，按顺序循环并在停止时释放', async t => {
  const { backend, platform } = await setup(t);
  platform.startGame();
  await backend.tick();
  const steps = [...Array.from({ length: 10 }, () => ({ type: 'mouse', button: 'left' })), { type: 'key', code: 'Space' }];
  const waitFor = async (predicate, label, timeoutMs = 6000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await sleep(15);
    }
    assert.fail('等待超时：' + label + '，实际 ' + JSON.stringify(platform.actions.map(a => a.type + ':' + (a.button || a.code || ''))));
  };
  const run = backend.automation.start({ input: { kind: 'macro', steps }, holdMs: 50, intervalMs: 80, durationSeconds: 10 });
  assert.equal(run.state, 'running');
  await waitFor(() => platform.actions.length >= 22, '完成 10 次左键 + 1 次空格');
  const expected = [
    ...Array.from({ length: 10 }, () => ['mouseDown:left', 'mouseUp:left']).flat(),
    'keyDown:Space', 'keyUp:Space',
  ];
  assert.deepEqual(platform.actions.slice(0, 22).map(a => a.type + ':' + (a.button || a.code)), expected);
  assert.ok(platform.actions.every(a => a.hwnd === platform.window.hwnd));
  backend.automation.stop(run.runId);
  const last = platform.actions[platform.actions.length - 1];
  assert.ok(last.type === 'mouseUp' || last.type === 'keyUp', '停止时应释放当前按下的按键或鼠标键');
  const countAfterStop = platform.actions.length;
  await sleep(160);
  assert.equal(platform.actions.length, countAfterStop, '停止后不应继续投递');
});

test('平台不支持后台鼠标时，含鼠标步骤的键盘鼠标操作被拒绝，纯键盘操作仍可启动', async t => {
  const { backend, platform } = await setup(t, { supportsMouse: false });
  platform.startGame();
  await backend.tick();
  await assert.rejects(async () => backend.automation.start({
    input: { kind: 'macro', steps: [{ type: 'mouse', button: 'left' }] }, holdMs: 50, intervalMs: 80, durationSeconds: 5,
  }), err => err.status === 400 && err.code === 'UNSUPPORTED_INPUT');
  const run = backend.automation.start({
    input: { kind: 'macro', steps: [{ type: 'key', code: 'KeyR' }] }, holdMs: 50, intervalMs: 80, durationSeconds: 5,
  });
  assert.equal(run.state, 'running');
  assert.deepEqual([platform.actions[0].type, platform.actions[0].code], ['keyDown', 'KeyR']);
  backend.automation.stop(run.runId);
});

test('支持虚拟摇杆的平台：摇杆按下并在停止时归中', async t => {
  const { backend, platform } = await setup(t, { supportsStick: true });
  platform.startGame();
  await backend.tick();
  const run = backend.automation.start({
    input: { kind: 'stick', side: 'left', x: 0.4, y: -0.2 }, holdMs: 50, intervalMs: 200, durationSeconds: 5,
  });
  assert.equal(run.state, 'running');
  assert.equal(platform.actions[0].type, 'stick');
  assert.deepEqual([platform.actions[0].side, platform.actions[0].x, platform.actions[0].y], ['left', 0.4, -0.2]);
  backend.automation.stop(run.runId);
  const reset = platform.actions.filter(a => a.type === 'stickReset');
  assert.ok(reset.length >= 1);
  assert.equal(reset[reset.length - 1].side, 'left');
});
