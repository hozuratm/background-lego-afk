import { AppError, badRequest } from './errors.mjs';
import { isPlainObject } from './util.mjs';
import { isSupportedKeyCode } from './keys.mjs';

export const LEVELS = Object.freeze(['debug', 'info', 'warn', 'error']);
export const RULE_KINDS = Object.freeze([
  'process_exit', 'window_hung', 'window_blur', 'cpu_high', 'memory_high', 'gpu_high', 'controller_disconnect',
]);
export const THRESHOLD_KINDS = Object.freeze(new Set(['window_blur', 'cpu_high', 'memory_high', 'gpu_high']));
export const PERCENT_KINDS = Object.freeze(new Set(['cpu_high', 'gpu_high']));
const MAX_DIMENSION = 32768;
const MAX_PRESETS = 200;
export const MAX_RULES = 100;
/** 默认冷却时间：进程退出这类低频关键事件不冷却，其余规则 60 秒。 */
export const defaultCooldownMs = kind => (kind === 'process_exit' ? 0 : 60000);

const invalidLayout = message => badRequest('INVALID_LAYOUT', message);
const invalidConfig = reason => badRequest('INVALID_CONFIG', `配置格式无效：${reason}`);
const invalidRule = message => badRequest('INVALID_RULE', message);

const isInt = Number.isSafeInteger;

/** 校验并归一化窗口矩形。 */
export function validateRect(rect, onError = invalidLayout) {
  if (!isPlainObject(rect)) throw onError('缺少窗口矩形信息');
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(isInt)) throw onError('窗口坐标与宽高必须为整数');
  if (width <= 0 || height <= 0) throw onError('窗口宽高必须为正整数');
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) throw onError('窗口尺寸超出允许范围');
  if (!Number.isSafeInteger(x + width) || !Number.isSafeInteger(y + height)) throw onError('窗口坐标超出允许范围');
  return { x, y, width, height };
}

/** 由显示器工作区计算虚拟桌面边界。 */
export function virtualDesktopBounds(displays) {
  const valid = (displays || []).filter(d => d && d.workArea && [d.workArea.x, d.workArea.y, d.workArea.width, d.workArea.height].every(isInt));
  if (!valid.length) return null;
  const minX = Math.min(...valid.map(d => d.workArea.x));
  const minY = Math.min(...valid.map(d => d.workArea.y));
  const maxX = Math.max(...valid.map(d => d.workArea.x + d.workArea.width));
  const maxY = Math.max(...valid.map(d => d.workArea.y + d.workArea.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

const intersectionArea = (a, b) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

const containedIn = (rect, bounds) =>
  rect.x >= bounds.x && rect.y >= bounds.y &&
  rect.x + rect.width <= bounds.x + bounds.width &&
  rect.y + rect.height <= bounds.y + bounds.height;

/**
 * 校验布局请求：显示器存在、宽高为正整数、位于虚拟桌面内且与目标显示器有交集。
 * @param {unknown} body
 * @param {{id:string, workArea:{x:number,y:number,width:number,height:number}}[]} displays
 */
export function validateLayout(body, displays) {
  if (!isPlainObject(body)) throw invalidLayout('布局参数格式无效');
  if (typeof body.displayId !== 'string' || !body.displayId.trim()) throw invalidLayout('缺少有效的显示器标识');
  if (typeof body.activate !== 'boolean') throw invalidLayout('激活窗口参数必须为布尔值');
  const rect = validateRect(body.rect);
  const list = Array.isArray(displays) ? displays : [];
  const display = list.find(d => d && d.id === body.displayId);
  if (!display) throw badRequest('DISPLAY_NOT_FOUND', '指定的显示器不存在或已断开');
  const bounds = virtualDesktopBounds(list);
  if (bounds && !containedIn(rect, bounds)) throw invalidLayout('布局超出虚拟桌面范围');
  if (display.workArea && intersectionArea(rect, display.workArea) <= 0) {
    throw invalidLayout('布局坐标不在目标显示器范围内');
  }
  return { displayId: body.displayId, rect, activate: body.activate };
}

export function validatePreset(preset, index) {
  if (!isPlainObject(preset)) throw invalidConfig(`第 ${index + 1} 个预设格式无效`);
  if (typeof preset.id !== 'string' || !preset.id || preset.id.length > 128) throw invalidConfig(`第 ${index + 1} 个预设缺少有效 ID`);
  if (typeof preset.name !== 'string' || !preset.name.trim() || preset.name.length > 64) {
    throw invalidConfig(`第 ${index + 1} 个预设名称必须为 1–64 个字符`);
  }
  if (typeof preset.displayId !== 'string' || !preset.displayId || preset.displayId.length > 256) {
    throw invalidConfig(`第 ${index + 1} 个预设缺少有效显示器标识`);
  }
  if (typeof preset.activate !== 'boolean') throw invalidConfig(`第 ${index + 1} 个预设的 activate 必须为布尔值`);
  const rect = validateRect(preset.rect, message => invalidConfig(`第 ${index + 1} 个预设${message}`));
  return { id: preset.id, name: preset.name, displayId: preset.displayId, rect, activate: preset.activate };
}

/** 严格校验配置对象（与前端 parseConfig 规则一致，并附带更明确的原因）。 */
export function validateConfig(config) {
  if (!isPlainObject(config)) throw invalidConfig('必须为 JSON 对象');
  if (config.version !== 1) throw invalidConfig('版本必须为 1');
  if (!isInt(config.refreshMs) || config.refreshMs < 1000 || config.refreshMs > 60000) {
    throw invalidConfig('刷新间隔必须为 1000–60000 毫秒的整数');
  }
  if (typeof config.sound !== 'boolean') throw invalidConfig('sound 必须为布尔值');
  if (typeof config.windowsNotifications !== 'boolean') throw invalidConfig('windowsNotifications 必须为布尔值');
  if (!LEVELS.includes(config.logLevel)) throw invalidConfig('日志级别无效');
  if (!Array.isArray(config.presets)) throw invalidConfig('presets 必须为数组');
  if (config.presets.length > MAX_PRESETS) throw invalidConfig(`预设数量不能超过 ${MAX_PRESETS}`);
  const presets = config.presets.map(validatePreset);
  if (new Set(presets.map(p => p.id)).size !== presets.length) throw invalidConfig('预设 ID 重复');
  return {
    version: 1,
    refreshMs: config.refreshMs,
    sound: config.sound,
    windowsNotifications: config.windowsNotifications,
    logLevel: config.logLevel,
    presets,
  };
}

/** 校验规则主体（新增或更新时使用，不含 id）。 */
export function validateRuleInput(body) {
  if (!isPlainObject(body)) throw invalidRule('规则格式无效');
  const { kind, enabled, intervalMs } = body;
  if (!RULE_KINDS.includes(kind)) throw invalidRule('不支持的规则类型');
  if (typeof enabled !== 'boolean') throw invalidRule('启用状态必须为布尔值');
  if (!isInt(intervalMs) || intervalMs < 500 || intervalMs > 60000) {
    throw invalidRule('检测间隔必须为 500–60000 毫秒的整数');
  }
  let threshold = body.threshold ?? null;
  if (body.threshold === undefined) threshold = null;
  if (THRESHOLD_KINDS.has(kind)) {
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0) {
      throw invalidRule('该规则需要大于 0 的数值阈值');
    }
    if (PERCENT_KINDS.has(kind) && threshold > 100) throw invalidRule('百分比阈值必须在 0–100 之间');
  } else if (threshold !== null) {
    throw invalidRule('该规则的阈值必须为 null');
  }
  let cooldownMs = body.cooldownMs;
  if (cooldownMs === undefined || cooldownMs === null) cooldownMs = defaultCooldownMs(kind);
  if (!isInt(cooldownMs) || cooldownMs < 0 || cooldownMs > 3600000) {
    throw invalidRule('冷却时间必须为 0–3600000 毫秒的整数');
  }
  return { kind, enabled, threshold, intervalMs, cooldownMs };
}

const invalidAutomation = message => badRequest('INVALID_AUTOMATION', message);

/** 校验自动挂机 / 后台输入配置。 */
export function validateAutomationProfile(profile) {
  if (!isPlainObject(profile)) throw invalidAutomation('任务参数格式无效');
  const input = profile.input;
  if (!isPlainObject(input)) throw invalidAutomation('缺少输入类型');
  let normalizedInput;
  if (input.kind === 'keyboard') {
    if (!isSupportedKeyCode(input.code)) throw invalidAutomation('不支持的按键代码');
    normalizedInput = { kind: 'keyboard', code: input.code };
  } else if (input.kind === 'alternate') {
    if (!isSupportedKeyCode(input.leftCode) || !isSupportedKeyCode(input.rightCode)) {
      throw invalidAutomation('不支持的按键代码');
    }
    if (input.leftCode === input.rightCode) throw invalidAutomation('左右移动按键不能相同');
    normalizedInput = { kind: 'alternate', leftCode: input.leftCode, rightCode: input.rightCode };
  } else if (input.kind === 'cycle') {
    if (!Array.isArray(input.codes) || input.codes.length < 2 || input.codes.length > 8) {
      throw invalidAutomation('交替按键列表必须为 2–8 个按键代码');
    }
    if (!input.codes.every(isSupportedKeyCode)) throw invalidAutomation('不支持的按键代码');
    if (new Set(input.codes).size !== input.codes.length) throw invalidAutomation('交替按键列表不能包含重复按键');
    normalizedInput = { kind: 'cycle', codes: [...input.codes] };
  } else if (input.kind === 'macro') {
    // 键盘鼠标操作录制序列：步骤数量不设上限（仅受请求体 1 MiB 限制）。
    if (!Array.isArray(input.steps) || input.steps.length === 0) throw invalidAutomation('键盘鼠标操作至少需要录制一步');
    normalizedInput = {
      kind: 'macro',
      steps: input.steps.map((step, index) => {
        if (!isPlainObject(step)) throw invalidAutomation(`第 ${index + 1} 步格式无效`);
        if (step.type === 'key') {
          if (!isSupportedKeyCode(step.code)) throw invalidAutomation(`第 ${index + 1} 步不支持的按键代码`);
          return { type: 'key', code: step.code };
        }
        if (step.type === 'mouse') {
          if (!['left', 'right', 'middle'].includes(step.button)) throw invalidAutomation(`第 ${index + 1} 步不支持的鼠标按键`);
          return { type: 'mouse', button: step.button };
        }
        throw invalidAutomation(`第 ${index + 1} 步操作类型必须为 key 或 mouse`);
      }),
    };
  } else if (input.kind === 'stick') {
    if (input.side !== 'left' && input.side !== 'right') throw invalidAutomation('摇杆方向必须为 left 或 right');
    const { x, y } = input;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) ||
        Math.abs(x) > 1 || Math.abs(y) > 1) {
      throw invalidAutomation('摇杆轴必须为 -1 至 1 之间的数值');
    }
    if (x === 0 && y === 0) throw invalidAutomation('摇杆轴不能同时为 0');
    normalizedInput = { kind: 'stick', side: input.side, x, y };
  } else {
    throw invalidAutomation('输入类型必须为 keyboard、alternate、cycle、macro 或 stick');
  }
  const { holdMs, intervalMs, durationSeconds } = profile;
  if (!isInt(holdMs) || holdMs < 50 || holdMs > 10000) throw invalidAutomation('保持时间必须为 50–10000 毫秒的整数');
  if (!isInt(intervalMs) || intervalMs <= holdMs || intervalMs > 60000) {
    throw invalidAutomation('重复间隔必须为大于保持时间且不超过 60000 毫秒的整数');
  }
  if (!isInt(durationSeconds) || durationSeconds < 1 || durationSeconds > 14400) {
    throw invalidAutomation('运行时限必须为 1–14400 秒（最长 4 小时）的整数');
  }
  return { input: normalizedInput, holdMs, intervalMs, durationSeconds };
}

/** 校验手动监控目标：pid / processName / titleContains 三选一；null 或 { auto: true } 表示恢复自动识别。 */
export function validateTarget(body) {
  if (body === null || body === undefined || body?.auto === true) return null;
  if (!isPlainObject(body)) throw badRequest('INVALID_TARGET', '目标参数格式无效');
  const given = ['pid', 'processName', 'titleContains'].filter(key => body[key] !== undefined && body[key] !== null);
  if (given.length !== 1) throw badRequest('INVALID_TARGET', 'pid、processName、titleContains 必须且只能提供一个');
  if (given[0] === 'pid') {
    if (!isInt(body.pid) || body.pid <= 4 || body.pid > 0xffffffff) throw badRequest('INVALID_TARGET', 'pid 必须为有效的进程编号');
    return { pid: body.pid };
  }
  const text = body[given[0]];
  if (typeof text !== 'string' || !text.trim() || text.length > 128) throw badRequest('INVALID_TARGET', `${given[0]} 必须为 1–128 个字符的字符串`);
  if (given[0] === 'processName' && /[\\/:*?"<>|]/.test(text)) throw badRequest('INVALID_TARGET', '进程名不能包含路径或特殊字符');
  return { [given[0]]: text.trim() };
}

/** 校验日志级别筛选参数；空字符串/null 视为不过滤。 */
export function validateLevelFilter(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!LEVELS.includes(value)) throw badRequest('INVALID_LEVEL', '日志级别无效');
  return value;
}

/** 解析并校验正整数查询参数。 */
export function parseLimit(value, { fallback, min = 1, max = 1000 }) {
  if (value === null || value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(String(value))) throw badRequest('INVALID_LIMIT', 'limit 参数必须为正整数');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw badRequest('INVALID_LIMIT', `limit 参数必须在 ${min}–${max} 之间`);
  }
  return number;
}

export { AppError };
