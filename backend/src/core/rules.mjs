const fmt = value => {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
};

const RESOURCE_RULES = {
  cpu_high: {
    metric: 'cpuPercent',
    label: 'CPU 占用',
    unit: '%',
    message: (value, threshold, label) => `${label} CPU 占用 ${fmt(value)}% 超过阈值 ${fmt(threshold)}%`,
  },
  memory_high: {
    metric: 'memoryMiB',
    label: '内存占用',
    unit: ' MiB',
    message: (value, threshold, label) => `${label}内存占用 ${fmt(value)} MiB 超过阈值 ${fmt(threshold)} MiB`,
  },
  gpu_high: {
    metric: 'gpuPercent',
    label: 'GPU 占用',
    unit: '%',
    message: (value, threshold, label) => `${label} GPU 占用 ${fmt(value)}% 超过阈值 ${fmt(threshold)}%`,
  },
};

/**
 * 评估单条规则。runtime 为该规则 id 对应的持久化评估状态（在两次评估间保留）。
 * 返回 { severity, message } 或 null。所有规则均为边沿触发：
 * 状态/指标从“未满足”变为“满足”时提醒一次，恢复后才重新武装，从而避免重复弹窗。
 */
export function evaluateRule(rule, runtime, state, nowMs) {
  const label = state.label || '堡垒之夜';
  switch (rule.kind) {
    case 'process_exit': {
      const running = !!state.process?.running;
      const pid = state.process?.pid ?? null;
      const previous = runtime.running;
      const previousPid = runtime.pid ?? null;
      runtime.running = running;
      runtime.pid = running ? pid : null;
      if (previous === true && !running) return { severity: 'error', message: `${label}进程已退出` };
      // 两次评估之间进程退出并重新启动：PID 变化说明原进程已经退出过。
      if (previous === true && running && previousPid !== null && pid !== null && previousPid !== pid) {
        return { severity: 'error', message: `${label}进程已退出并重新启动` };
      }
      return null;
    }
    case 'window_hung': {
      const win = state.window;
      if (!win) { runtime.hung = null; return null; }
      if (win.responsive === false) {
        if (runtime.hung !== true) {
          runtime.hung = true;
          return { severity: 'error', message: `${label}窗口无响应` };
        }
        return null;
      }
      runtime.hung = win.responsive === true ? false : null;
      return null;
    }
    case 'window_blur': {
      const win = state.window;
      if (!win) { runtime.blurNotified = false; return null; }
      if (win.focused) { runtime.blurNotified = false; return null; }
      const since = typeof win.blurSince === 'number' ? win.blurSince : nowMs;
      const elapsedMs = Math.max(0, nowMs - since);
      if (elapsedMs >= rule.threshold * 1000) {
        if (!runtime.blurNotified) {
          runtime.blurNotified = true;
          return { severity: 'warn', message: `${label}窗口持续失焦 ${fmt(rule.threshold)} 秒` };
        }
      }
      return null;
    }
    case 'cpu_high':
    case 'memory_high':
    case 'gpu_high': {
      const config = RESOURCE_RULES[rule.kind];
      const game = state.game;
      if (!state.process?.running || !game) { runtime.above = false; return null; }
      const value = game[config.metric];
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      const above = value > rule.threshold;
      const wasAbove = runtime.above === true;
      runtime.above = above;
      if (above && !wasAbove) return { severity: 'warn', message: config.message(value, rule.threshold, label) };
      return null;
    }
    case 'controller_disconnect': {
      const current = new Map();
      for (const device of state.devices || []) {
        if (device.kind === 'controller' && device.connected !== false) current.set(device.id, device.name || device.id);
      }
      const previous = runtime.controllers;
      runtime.controllers = current;
      if (!previous) return null;
      const lost = [...previous.entries()].filter(([id]) => !current.has(id));
      if (!lost.length) return null;
      // 手柄数量没有减少：只是换了 USB 口或槽位编号变化，不算断开。
      if (current.size >= previous.size) return null;
      if (lost.length === 1) return { severity: 'warn', message: `手柄「${lost[0][1]}」已断开连接` };
      return { severity: 'warn', message: `${lost.length} 个手柄已断开连接：${lost.map(([, name]) => name).join('、')}` };
    }
    default:
      return null;
  }
}

/** 状态迁移类规则：每个监控周期都评估，不受 intervalMs 限制，避免两次评估之间的瞬时变化被漏掉。 */
const EVENT_KINDS = new Set(['process_exit', 'window_hung', 'controller_disconnect']);

/**
 * 规则引擎：资源与时长类规则按 intervalMs 调度；状态迁移类规则每个周期评估；
 * 触发后按规则的 cooldownMs 去抖，并记录最近触发时间。
 * 触发后通过 onNotice 生成提醒（写入历史、推送事件、按配置发送系统通知/声音）。
 */
export class RuleEngine {
  constructor({ ruleStore, monitor, onNotice, logger = null, now = () => new Date() }) {
    this.ruleStore = ruleStore;
    this.monitor = monitor;
    this.onNotice = onNotice;
    this.logger = logger;
    this.now = now;
    this.lastEval = new Map();
    this.runtimes = new Map();
    this.triggered = new Map();
    this.suppressed = new Map();
  }

  /** 最近一次实际发出提醒的时间（ISO 字符串），没有则为 null。 */
  lastTriggeredAt(id) {
    const at = this.triggered.get(id);
    return typeof at === 'number' ? new Date(at).toISOString() : null;
  }

  runtime(id) {
    let rt = this.runtimes.get(id);
    if (!rt) {
      rt = {};
      this.runtimes.set(id, rt);
    }
    return rt;
  }

  resetRule(id, { forget = false } = {}) {
    this.runtimes.delete(id);
    this.lastEval.delete(id);
    if (forget) { this.triggered.delete(id); this.suppressed.delete(id); }
  }

  check(nowMs = this.now().getTime()) {
    const state = this.monitor.state;
    if (!state.at) return;
    const rules = this.ruleStore.list();
    const alive = new Set(rules.map(r => r.id));
    for (const id of [...this.runtimes.keys()]) {
      if (!alive.has(id)) { this.runtimes.delete(id); this.lastEval.delete(id); }
    }
    for (const id of [...this.triggered.keys()]) {
      if (!alive.has(id)) { this.triggered.delete(id); this.suppressed.delete(id); }
    }
    for (const rule of rules) {
      if (!rule.enabled) {
        this.resetRule(rule.id);
        continue;
      }
      const last = this.lastEval.get(rule.id);
      if (!EVENT_KINDS.has(rule.kind) && typeof last === 'number' && nowMs - last < rule.intervalMs) continue;
      this.lastEval.set(rule.id, nowMs);
      try {
        const notice = evaluateRule(rule, this.runtime(rule.id), state, nowMs);
        if (notice) {
          const cooldown = Number.isFinite(rule.cooldownMs) ? rule.cooldownMs : 0;
          const lastAt = this.triggered.get(rule.id);
          if (cooldown > 0 && typeof lastAt === 'number' && nowMs >= lastAt && nowMs - lastAt < cooldown) {
            const count = (this.suppressed.get(rule.id) || 0) + 1;
            this.suppressed.set(rule.id, count);
            this.logger?.debug(`规则 ${rule.kind} 处于冷却期，已抑制一次提醒（累计 ${count} 次）`);
            continue;
          }
          this.triggered.set(rule.id, nowMs);
          this.suppressed.delete(rule.id);
          this.onNotice({
            kind: rule.kind,
            severity: notice.severity,
            message: notice.message,
            at: new Date(nowMs),
            ruleId: rule.id,
          });
        }
      } catch (error) {
        this.logger?.error(`规则评估失败（${rule.kind}）：${error?.message || error}`);
      }
    }
  }
}
