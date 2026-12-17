import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateRect, validateLayout, validateConfig, validateRuleInput, validateAutomationProfile,
  validateLevelFilter, parseLimit, virtualDesktopBounds,
} from '../src/core/validation.mjs';
import { toVirtualKey, isSupportedKeyCode } from '../src/core/keys.mjs';

const displays = [
  { id: 'mon-a', name: 'A', primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  { id: 'mon-b', name: 'B', primary: false, workArea: { x: -1600, y: 0, width: 1600, height: 900 } },
];

test('validateRect 接受合法整数矩形', () => {
  assert.deepEqual(validateRect({ x: -1600, y: 24, width: 640, height: 360 }), { x: -1600, y: 24, width: 640, height: 360 });
});

test('validateRect 拒绝非整数、非正宽高与缺失字段', () => {
  assert.throws(() => validateRect(null), /缺少窗口矩形/);
  assert.throws(() => validateRect({ x: 0.5, y: 0, width: 100, height: 100 }), /整数/);
  assert.throws(() => validateRect({ x: 0, y: 0, width: 0, height: 100 }), /正整数/);
  assert.throws(() => validateRect({ x: 0, y: 0, width: 100, height: -5 }), /正整数/);
  assert.throws(() => validateRect({ x: 0, y: 0, width: 100000, height: 100 }), /超出允许范围/);
  assert.throws(() => validateRect({ x: Number.MAX_SAFE_INTEGER, y: 0, width: 10, height: 10 }), /超出允许范围/);
});

test('virtualDesktopBounds 支持负坐标并覆盖所有显示器', () => {
  assert.deepEqual(virtualDesktopBounds(displays), { x: -1600, y: 0, width: 3520, height: 1040 });
  assert.equal(virtualDesktopBounds([]), null);
});

test('validateLayout 接受合法布局（含负坐标副屏）', () => {
  assert.deepEqual(
    validateLayout({ displayId: 'mon-b', rect: { x: -1600, y: 24, width: 640, height: 360 }, activate: false }, displays),
    { displayId: 'mon-b', rect: { x: -1600, y: 24, width: 640, height: 360 }, activate: false },
  );
  const front = validateLayout({ displayId: 'mon-a', rect: { x: 0, y: 0, width: 1920, height: 1040 }, activate: true }, displays);
  assert.equal(front.activate, true);
});

test('validateLayout 拒绝不存在的显示器、越界坐标与错误显示器', () => {
  const base = { displayId: 'mon-a', rect: { x: 0, y: 0, width: 640, height: 360 }, activate: false };
  assert.throws(() => validateLayout({ ...base, displayId: '' }, displays), /显示器标识/);
  assert.throws(() => validateLayout({ ...base, displayId: 'missing' }, displays), err => err.code === 'DISPLAY_NOT_FOUND');
  assert.throws(() => validateLayout({ ...base, rect: { x: 1900, y: 0, width: 640, height: 360 } }, displays), /虚拟桌面/);
  assert.throws(() => validateLayout({ ...base, rect: { x: -2000, y: 0, width: 640, height: 360 } }, displays), /虚拟桌面/);
  assert.throws(() => validateLayout({ ...base, rect: { x: -1600, y: 0, width: 640, height: 360 } }, displays), /目标显示器/);
  assert.throws(() => validateLayout({ ...base, activate: 'yes' }, displays), /布尔值/);
  assert.throws(() => validateLayout({ ...base, rect: { x: 0, y: 0, width: 0, height: 360 } }, displays), /正整数/);
  assert.throws(() => validateLayout(null, displays), /格式无效/);
});

const validConfig = () => ({
  version: 1, refreshMs: 1500, sound: false, windowsNotifications: false, logLevel: 'info', presets: [],
});

test('validateConfig 接受合法配置与预设', () => {
  const config = validConfig();
  config.presets = [{
    id: 'p1', name: '双屏布局', displayId: 'mon-b',
    rect: { x: -1600, y: 0, width: 1600, height: 900 }, activate: false,
  }];
  const result = validateConfig(config);
  assert.deepEqual(result, config);
  assert.notEqual(result, config);
});

test('validateConfig 拒绝各类非法配置', () => {
  assert.throws(() => validateConfig(null), /配置格式无效/);
  assert.throws(() => validateConfig({ ...validConfig(), version: 2 }), /版本/);
  assert.throws(() => validateConfig({ ...validConfig(), refreshMs: 999 }), /刷新间隔/);
  assert.throws(() => validateConfig({ ...validConfig(), refreshMs: 60001 }), /刷新间隔/);
  assert.throws(() => validateConfig({ ...validConfig(), refreshMs: 1500.5 }), /刷新间隔/);
  assert.throws(() => validateConfig({ ...validConfig(), sound: 'no' }), /sound/);
  assert.throws(() => validateConfig({ ...validConfig(), windowsNotifications: 1 }), /windowsNotifications/);
  assert.throws(() => validateConfig({ ...validConfig(), logLevel: 'trace' }), /日志级别/);
  assert.throws(() => validateConfig({ ...validConfig(), presets: {} }), /presets/);
  const preset = { id: 'p1', name: '小窗', displayId: 'mon-a', rect: { x: 0, y: 0, width: 640, height: 360 }, activate: false };
  assert.throws(() => validateConfig({ ...validConfig(), presets: [preset, { ...preset }] }), /重复/);
  assert.throws(() => validateConfig({ ...validConfig(), presets: [{ ...preset, name: '  ' }] }), /名称/);
  assert.throws(() => validateConfig({ ...validConfig(), presets: [{ ...preset, name: 'x'.repeat(65) }] }), /名称/);
  assert.throws(() => validateConfig({ ...validConfig(), presets: [{ ...preset, rect: { x: 0, y: 0, width: 0, height: 10 } }] }), /预设/);
  assert.throws(() => validateConfig({ ...validConfig(), presets: [{ ...preset, activate: 1 }] }), /activate/);
  assert.throws(() => validateConfig({ ...validConfig(), presets: [{ ...preset, id: '' }] }), /ID/);
});

test('validateRuleInput 校验阈值规则与状态规则', () => {
  assert.deepEqual(
    validateRuleInput({ kind: 'window_blur', enabled: true, threshold: 60, intervalMs: 1500 }),
    { kind: 'window_blur', enabled: true, threshold: 60, intervalMs: 1500, cooldownMs: 60000 },
  );
  assert.deepEqual(
    validateRuleInput({ kind: 'process_exit', enabled: true, threshold: null, intervalMs: 500 }),
    { kind: 'process_exit', enabled: true, threshold: null, intervalMs: 500, cooldownMs: 0 },
  );
  assert.deepEqual(
    validateRuleInput({ kind: 'controller_disconnect', enabled: false, intervalMs: 1000 }),
    { kind: 'controller_disconnect', enabled: false, threshold: null, intervalMs: 1000, cooldownMs: 60000 },
  );
  assert.throws(() => validateRuleInput({ kind: 'nope', enabled: true, threshold: null, intervalMs: 500 }), /规则类型/);
  assert.throws(() => validateRuleInput({ kind: 'cpu_high', enabled: true, threshold: 101, intervalMs: 500 }), /0–100/);
  assert.throws(() => validateRuleInput({ kind: 'gpu_high', enabled: true, threshold: 0, intervalMs: 500 }), /大于 0/);
  assert.throws(() => validateRuleInput({ kind: 'memory_high', enabled: true, threshold: null, intervalMs: 500 }), /阈值/);
  assert.throws(() => validateRuleInput({ kind: 'window_blur', enabled: true, threshold: 60, intervalMs: 499 }), /检测间隔/);
  assert.throws(() => validateRuleInput({ kind: 'window_blur', enabled: true, threshold: 60, intervalMs: 60001 }), /检测间隔/);
  assert.throws(() => validateRuleInput({ kind: 'window_blur', enabled: 'yes', threshold: 60, intervalMs: 1000 }), /启用状态/);
  assert.throws(() => validateRuleInput({ kind: 'process_exit', enabled: true, threshold: 5, intervalMs: 500 }), /null/);
});

test('validateAutomationProfile 接受键盘、左右交替与摇杆配置', () => {
  assert.deepEqual(
    validateAutomationProfile({ input: { kind: 'keyboard', code: 'Space' }, holdMs: 100, intervalMs: 3000, durationSeconds: 300 }),
    { input: { kind: 'keyboard', code: 'Space' }, holdMs: 100, intervalMs: 3000, durationSeconds: 300 },
  );
  assert.deepEqual(
    validateAutomationProfile({ input: { kind: 'alternate', leftCode: 'KeyA', rightCode: 'KeyD' }, holdMs: 4000, intervalMs: 4200, durationSeconds: 1800 }),
    { input: { kind: 'alternate', leftCode: 'KeyA', rightCode: 'KeyD' }, holdMs: 4000, intervalMs: 4200, durationSeconds: 1800 },
  );
  assert.deepEqual(
    validateAutomationProfile({ input: { kind: 'cycle', codes: ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'Space'] }, holdMs: 4000, intervalMs: 4200, durationSeconds: 14400 }),
    { input: { kind: 'cycle', codes: ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'Space'] }, holdMs: 4000, intervalMs: 4200, durationSeconds: 14400 },
  );
  const macroSteps = [...Array.from({ length: 10 }, () => ({ type: 'mouse', button: 'left' })), { type: 'key', code: 'Space' }];
  assert.deepEqual(
    validateAutomationProfile({ input: { kind: 'macro', steps: macroSteps }, holdMs: 60, intervalMs: 200, durationSeconds: 14400 }),
    { input: { kind: 'macro', steps: macroSteps }, holdMs: 60, intervalMs: 200, durationSeconds: 14400 },
  );
  // 步骤数量不设上限：大量步骤同样接受
  const manySteps = Array.from({ length: 500 }, (_, i) => (i % 2 ? { type: 'mouse', button: 'right' } : { type: 'key', code: 'KeyR' }));
  assert.equal(
    validateAutomationProfile({ input: { kind: 'macro', steps: manySteps }, holdMs: 60, intervalMs: 200, durationSeconds: 300 }).input.steps.length,
    500,
  );
  assert.deepEqual(
    validateAutomationProfile({ input: { kind: 'stick', side: 'left', x: 0.4, y: 0 }, holdMs: 50, intervalMs: 60, durationSeconds: 1 }),
    { input: { kind: 'stick', side: 'left', x: 0.4, y: 0 }, holdMs: 50, intervalMs: 60, durationSeconds: 1 },
  );
});

test('validateAutomationProfile 拒绝越界与非法输入', () => {
  const base = { input: { kind: 'keyboard', code: 'KeyW' }, holdMs: 100, intervalMs: 3000, durationSeconds: 300 };
  const withInput = input => ({ ...base, input });
  assert.throws(() => validateAutomationProfile(null), /格式无效/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'keyboard', code: 'MouseLeft' })), /按键代码/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'mouse', code: 'Space' })), /输入类型/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'stick', side: 'left', x: 0, y: 0 })), /同时为 0/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'alternate', leftCode: 'KeyA', rightCode: 'KeyA' })), /不能相同/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'alternate', leftCode: 'KeyA', rightCode: 'MouseLeft' })), /按键代码/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'alternate', leftCode: 'KeyA' })), /按键代码/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'cycle', codes: ['KeyA'] })), /2–8/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'cycle', codes: ['KeyA', 'KeyA', 'KeyW', 'KeyS', 'Space'] })), /重复按键/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'cycle', codes: ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'MouseLeft'] })), /按键代码/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'cycle', codes: ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'Space', 'Enter', 'Tab', 'KeyQ', 'KeyE'] })), /2–8/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'cycle', codes: 'KeyA,KeyD' })), /2–8/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'macro', steps: [] })), /至少需要录制一步/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'macro', steps: 'KeyA' })), /至少需要录制一步/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'macro', steps: [null] })), /第 1 步格式无效/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'macro', steps: [{ type: 'key', code: 'MouseLeft' }] })), /第 1 步不支持的按键代码/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'macro', steps: [{ type: 'mouse', button: 'back' }] })), /第 1 步不支持的鼠标按键/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'macro', steps: [{ type: 'wheel', delta: 1 }] })), /第 1 步操作类型/);
  assert.throws(() => validateAutomationProfile({ input: { kind: 'alternate', leftCode: 'KeyA', rightCode: 'KeyD' }, holdMs: 4000, intervalMs: 4000, durationSeconds: 60 }), /重复间隔/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'stick', side: 'left', x: 1.1, y: 0 })), /-1 至 1/);
  assert.throws(() => validateAutomationProfile(withInput({ kind: 'stick', side: 'middle', x: 0.5, y: 0 })), /left 或 right/);
  assert.throws(() => validateAutomationProfile({ ...base, holdMs: 49 }), /保持时间/);
  assert.throws(() => validateAutomationProfile({ ...base, holdMs: 10001 }), /保持时间/);
  assert.throws(() => validateAutomationProfile({ ...base, holdMs: 100.5 }), /保持时间/);
  assert.throws(() => validateAutomationProfile({ ...base, intervalMs: 100 }), /重复间隔/);
  assert.throws(() => validateAutomationProfile({ ...base, intervalMs: 60001 }), /重复间隔/);
  assert.throws(() => validateAutomationProfile({ ...base, durationSeconds: 0 }), /运行时限/);
  assert.throws(() => validateAutomationProfile({ ...base, durationSeconds: 14401 }), /运行时限/);
  assert.equal(validateAutomationProfile({ ...base, durationSeconds: 14400 }).durationSeconds, 14400, '最长运行时限为 4 小时（14400 秒）');
});

test('日志级别与 limit 参数校验', () => {
  assert.equal(validateLevelFilter(''), null);
  assert.equal(validateLevelFilter(null), null);
  assert.equal(validateLevelFilter('warn'), 'warn');
  assert.throws(() => validateLevelFilter('verbose'), /日志级别/);
  assert.equal(parseLimit(null, { fallback: 100, min: 1, max: 100 }), 100);
  assert.equal(parseLimit('1', { fallback: 100, min: 1, max: 100 }), 1);
  assert.throws(() => parseLimit('0', { fallback: 100, min: 1, max: 100 }), /limit/);
  assert.throws(() => parseLimit('101', { fallback: 100, min: 1, max: 100 }), /limit/);
  assert.throws(() => parseLimit('abc', { fallback: 100, min: 1, max: 100 }), /limit/);
});

test('按键映射覆盖前端提供的代码', () => {
  for (const code of ['Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    assert.equal(typeof toVirtualKey(code), 'number', code);
    assert.ok(isSupportedKeyCode(code));
  }
  assert.equal(toVirtualKey('Space'), 0x20);
  assert.equal(isSupportedKeyCode('NotAKey'), false);
  assert.equal(isSupportedKeyCode('toString'), false);
});
