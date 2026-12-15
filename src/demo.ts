import { baseConfig, id } from './model';
import type { Api, AutomationStatus, Config, Log, Notice, Rule, Snapshot } from './types';

const notice: Notice = { id: 'demo-notice', at: new Date().toISOString(), kind: 'window_blur', severity: 'warn', message: '堡垒之夜窗口持续失焦 60 秒' };
const state: Snapshot = {
  status: { running: true, startedAt: new Date(Date.now() - 4081000).toISOString() },
  window: { displayId: 'primary', rect: { x: 1240, y: 644, width: 640, height: 360 }, minimized: false, focused: false, responsive: true, topmost: false },
  foreground: { title: '其他游戏 · 演示窗口', isFortnite: false },
  system: { cpuPercent: 42, memoryMiB: 9412, gpuPercent: 61 },
  game: { cpuPercent: 16, memoryMiB: 3184, gpuPercent: 32 },
  displays: [
    { id: 'primary', name: '显示器 1', primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    { id: 'secondary', name: '显示器 2', primary: false, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
  ],
  devices: [
    { id: 'keyboard', kind: 'keyboard', name: 'USB 键盘', connected: true, batteryPercent: null },
    { id: 'mouse', kind: 'mouse', name: 'USB 鼠标', connected: true, batteryPercent: null },
    { id: 'pad', kind: 'controller', name: 'Xbox 无线手柄', connected: true, batteryPercent: 78 },
  ],
  input: { possibleConflict: true, message: '其他游戏处于前台，堡垒之夜失焦后可能无法接收手柄输入。' },
  latest: notice,
};
let config: Config = structuredClone(baseConfig);
let rules: Rule[] = [
  { id: 'exit', kind: 'process_exit', enabled: true, intervalMs: 1500, threshold: null },
  { id: 'blur', kind: 'window_blur', enabled: true, intervalMs: 1500, threshold: 60 },
];
let logs: Log[] = [{ id: 'demo-log', at: notice.at, level: 'info', message: '演示会话已就绪' }];
let automation: AutomationStatus = { supported: true, state: 'idle', runId: null, message: '演示只更新状态', endsAt: null };
const log = (message: string) => logs.unshift({ id: id(), at: new Date().toISOString(), level: 'info', message });
const updateWindow = (next: Partial<NonNullable<Snapshot['window']>>) => {
  if (!state.window) throw new Error('未找到目标窗口');
  state.window = { ...state.window, ...next };
  log('已更新演示窗口');
};

export const demoApi: Api = {
  snapshot: async () => structuredClone(state),
  layout: async value => {
    updateWindow({ displayId: value.displayId, rect: value.rect, minimized: false, focused: value.activate });
    if (value.activate) state.foreground = { title: '堡垒之夜', isFortnite: true };
    else if (state.foreground?.isFortnite) state.foreground = { title: '其他游戏 · 演示窗口', isFortnite: false };
    state.input = value.activate
      ? { possibleConflict: false, message: null }
      : { possibleConflict: true, message: '其他游戏处于前台，堡垒之夜失焦后可能无法接收手柄输入。' };
  },
  minimize: async () => {
    updateWindow({ minimized: true, focused: false });
    if (state.foreground?.isFortnite) state.foreground = { title: '其他游戏 · 演示窗口', isFortnite: false };
    state.input = { possibleConflict: true, message: '窗口已最小化，后台输入可能不可用。' };
  },
  restore: async () => updateWindow({ minimized: false }),
  topmost: async enabled => updateWindow({ topmost: enabled }),
  rules: async () => [...rules],
  addRule: async rule => {
    const created = { ...rule, id: id() };
    rules = [...rules, created];
    return created;
  },
  updateRule: async rule => {
    rules = rules.map(existing => existing.id === rule.id ? rule : existing);
    return rule;
  },
  deleteRule: async id => { rules = rules.filter(rule => rule.id !== id); },
  notices: async () => [notice],
  config: async () => config,
  saveConfig: async next => { config = next; return config; },
  logs: async level => logs.filter(log => !level || log.level === level),
  exportLogs: async level => new Blob([JSON.stringify(await demoApi.logs(level), null, 2)], { type: 'application/json' }),
  clearLogs: async () => { logs = []; },
  automation: async () => {
    if (automation.endsAt && Date.parse(automation.endsAt) <= Date.now()) {
      automation = { ...automation, state: 'idle', runId: null, endsAt: null, message: '已达到运行时限' };
      log('演示自动挂机已到期');
    }
    return automation;
  },
  startAutomation: async profile => {
    if ((await demoApi.automation()).state === 'running') throw new Error('已有运行中的任务');
    automation = { supported: true, state: 'running', runId: id(), message: '演示任务运行中',
      endsAt: new Date(Date.now() + profile.durationSeconds * 1000).toISOString() };
    log('已启动演示自动挂机');
    return automation;
  },
  stopAutomation: async runId => {
    if (automation.runId !== runId) throw new Error('任务已结束或已变更');
    automation = { ...automation, state: 'idle', runId: null, endsAt: null, message: '已停止' };
    log('已停止演示自动挂机');
    return automation;
  },
};

