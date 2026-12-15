import type { Config, DesktopSettings, Layout, Level, Preset, RuleKind } from './types';

export const ruleLabels: Record<RuleKind, string> = {
  process_exit: '进程退出', window_hung: '窗口无响应', window_blur: '窗口长时间失焦',
  cpu_high: 'CPU 占用过高', memory_high: '内存占用过高', gpu_high: 'GPU 占用过高',
  controller_disconnect: '手柄断开',
};
export const levels: Record<Level, string> = { debug: '调试', info: '信息', warn: '警告', error: '错误' };
export const baseConfig: Config = { version: 1, refreshMs: 1500, sound: false, windowsNotifications: false, logLevel: 'info', presets: [] };
export const baseDesktop: DesktopSettings = { autoStart: false, trayEnabled: false, minimizeToTray: false };
export const risk = '本工具提供窗口管理、资源监控及自动输入控制。自动挂机和模拟输入可能违反游戏平台规则并导致账号受限。请在明确允许的环境中使用模拟输入。后台输入能否独立投递取决于后端与游戏支持。';
export const id = () => crypto.randomUUID();

export function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback; }
  catch { return fallback; }
}
export function validLayout(value: Layout): boolean {
  const rect = value?.rect;
  return typeof value?.displayId === 'string' && !!value.displayId && typeof value.activate === 'boolean' &&
    !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
    rect.width > 0 && rect.height > 0;
}
export function parseConfig(raw: string): Config {
  const value = JSON.parse(raw) as Config;
  if (value?.version !== 1 || !Number.isInteger(value.refreshMs) || value.refreshMs < 1000 || value.refreshMs > 60000 ||
      typeof value.sound !== 'boolean' || typeof value.windowsNotifications !== 'boolean' ||
      !Object.hasOwn(levels, value.logLevel) || !Array.isArray(value.presets) ||
      !value.presets.every((p: Preset) => typeof p?.id === 'string' && typeof p.name === 'string' &&
        !!p.name.trim() && p.name.length <= 64 && validLayout(p)) ||
      new Set(value.presets.map(p => p.id)).size !== value.presets.length) throw new Error('配置格式无效');
  return value;
}
export function download(value: Blob, name: string) {
  const url = URL.createObjectURL(value);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
export const date = (value: string) => new Date(value).toLocaleString('zh-CN');
export const duration = (value: string | null) => {
  const seconds = value ? Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000)) : NaN;
  return Number.isFinite(seconds) ? `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds / 60) % 60} 分 ${seconds % 60} 秒` : '—';
};

