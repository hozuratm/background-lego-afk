import { clamp, round1, toIso } from './util.mjs';

const DEFAULT_LABEL = '堡垒之夜';
const SHIPPING_PATTERN = /^FortniteClient-Win64-Shipping.*\.exe$/i;

/** 从堡垒之夜相关进程中选择主进程：优先 Shipping 主程序，其次最早启动者。 */
export function chooseMainProcess(processes) {
  if (!Array.isArray(processes) || processes.length === 0) return null;
  const list = processes.filter(p => p && Number.isInteger(p.pid));
  if (!list.length) return null;
  const rank = p => {
    const name = String(p.name || '');
    if (/^FortniteClient-Win64-Shipping\.exe$/i.test(name)) return 0;
    if (SHIPPING_PATTERN.test(name)) return 1;
    return 2;
  };
  const startMs = p => {
    const t = p.startedAt instanceof Date ? p.startedAt.getTime() : Date.parse(p.startedAt);
    return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
  };
  return [...list].sort((a, b) => rank(a) - rank(b) || startMs(a) - startMs(b) || a.pid - b.pid)[0];
}

export function normalizeResource(raw) {
  if (!raw || typeof raw !== 'object') {
    return { cpuPercent: null, memoryMiB: null, gpuPercent: null };
  }
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const cpu = num(raw.cpuPercent);
  const memory = num(raw.memoryMiB);
  const gpu = num(raw.gpuPercent);
  return {
    cpuPercent: cpu === null ? null : round1(clamp(cpu, 0, 100)),
    memoryMiB: memory === null ? null : Math.max(0, Math.round(memory)),
    gpuPercent: gpu === null ? null : round1(clamp(gpu, 0, 100)),
  };
}

const intersection = (a, b) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

/** 根据窗口矩形计算所在显示器（最大交集，其次包含中心点，再次最近距离）。 */
export function displayIdForRect(rect, displays) {
  const list = Array.isArray(displays) ? displays : [];
  if (!list.length) return '';
  let best = null;
  let bestArea = 0;
  for (const d of list) {
    const area = d.workArea ? intersection(rect, d.workArea) : 0;
    if (area > bestArea) { best = d; bestArea = area; }
  }
  if (best) return best.id;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const center = list.find(d => d.workArea &&
    cx >= d.workArea.x && cx < d.workArea.x + d.workArea.width &&
    cy >= d.workArea.y && cy < d.workArea.y + d.workArea.height);
  if (center) return center.id;
  let nearest = list[0];
  let nearestDist = Infinity;
  for (const d of list) {
    if (!d.workArea) continue;
    const dx = Math.abs(cx - (d.workArea.x + d.workArea.width / 2));
    const dy = Math.abs(cy - (d.workArea.y + d.workArea.height / 2));
    const dist = dx + dy;
    if (dist < nearestDist) { nearestDist = dist; nearest = d; }
  }
  return nearest.id;
}

function sanitizeRect(raw) {
  if (!raw || typeof raw !== 'object') return { x: 0, y: 0, width: 0, height: 0 };
  const num = v => (Number.isFinite(v) ? Math.round(v) : 0);
  return { x: num(raw.x), y: num(raw.y), width: Math.max(0, num(raw.width)), height: Math.max(0, num(raw.height)) };
}

function sanitizeDevices(raw) {
  if (!Array.isArray(raw)) return [];
  const kinds = new Set(['keyboard', 'mouse', 'controller']);
  const result = [];
  const seen = new Set();
  for (const d of raw) {
    if (!d || typeof d.id !== 'string' || !d.id || !kinds.has(d.kind) || seen.has(d.id)) continue;
    seen.add(d.id);
    result.push({
      id: d.id,
      kind: d.kind,
      name: typeof d.name === 'string' && d.name ? d.name : '未知设备',
      connected: d.connected !== false,
      batteryPercent: typeof d.batteryPercent === 'number' && Number.isFinite(d.batteryPercent)
        ? clamp(Math.round(d.batteryPercent), 0, 100) : null,
    });
  }
  return result;
}

function sanitizeDisplays(raw) {
  if (!Array.isArray(raw)) return [];
  const result = [];
  for (const d of raw) {
    if (!d || typeof d.id !== 'string' || !d.id) continue;
    const wa = d.workArea || {};
    if (![wa.x, wa.y, wa.width, wa.height].every(Number.isSafeInteger) || wa.width <= 0 || wa.height <= 0) continue;
    result.push({
      id: d.id,
      name: typeof d.name === 'string' && d.name ? d.name : d.id,
      primary: !!d.primary,
      workArea: { x: wa.x, y: wa.y, width: wa.width, height: wa.height },
    });
  }
  return result;
}

/**
 * 定时监控：轮询平台层（进程、窗口、前台、显示器、资源、设备），
 * 维护最新状态、资源历史、失焦起点，并记录关键状态迁移。
 */
export class Monitor {
  constructor({ platform, logger, now = () => new Date(), historySize = 300, exposeForegroundTitle = false, onEvent = null, gapMs = 15000 }) {
    this.platform = platform;
    this.exposeForegroundTitle = !!exposeForegroundTitle;
    this.onEvent = onEvent;
    this.gapMs = gapMs;
    this.paused = false;
    this.target = null;
    this.logger = logger;
    this.now = now;
    this.historySize = historySize;
    this.history = [];
    this.lastRefreshAt = 0;
    this.inflight = null;
    this.errorNotified = new Set();
    this._state = {
      at: 0,
      process: { running: false, pid: null, name: null, startedAt: null, pids: [] },
      window: null,
      foreground: null,
      system: { cpuPercent: null, memoryMiB: null, gpuPercent: null },
      game: null,
      displays: [],
      devices: [],
      label: DEFAULT_LABEL,
      extra: { threads: null, handles: null },
    };
  }

  get state() {
    return this._state;
  }

  emit(type, extra = {}) {
    try { this.onEvent?.(type, extra); } catch (error) { this.logger?.debug(`事件处理失败：${error?.message || error}`); }
  }

  pause() {
    if (this.paused) return false;
    this.paused = true;
    this.logger?.info('监控已暂停');
    this.emit('monitor_changed', { paused: true });
    return true;
  }

  resume() {
    if (!this.paused) return false;
    this.paused = false;
    this.lastRefreshAt = 0;
    this.logger?.info('监控已恢复');
    this.emit('monitor_changed', { paused: false });
    return true;
  }

  /** 手动指定监控目标：{ pid } / { processName } / { titleContains }；传 null 恢复为自动识别 Fortnite。 */
  setTarget(target) {
    this.target = target ? { ...target } : null;
    this.lastRefreshAt = 0;
    this.logger?.info(target ? `监控目标已手动指定：${JSON.stringify(target)}` : '监控目标已恢复为自动识别');
    this.emit('monitor_changed', { paused: this.paused });
  }

  async safeCall(label, fn, fallback) {
    try {
      const value = await fn();
      this.errorNotified.delete(label);
      return value;
    } catch (error) {
      if (!this.errorNotified.has(label)) {
        this.errorNotified.add(label);
        this.logger?.warn(`采集「${label}」失败：${error?.message || error}`);
      }
      return fallback;
    }
  }

  refresh({ force = false } = {}) {
    if (this.paused && !force) return Promise.resolve();
    if (this.inflight) {
      if (!force) return this.inflight;
      return this.inflight.then(() => this.refresh());
    }
    this.inflight = this.doRefresh().catch(error => {
      this.logger?.error(`监控刷新异常：${error?.message || error}`);
    }).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  async ensureFresh(maxAgeMs = 1000) {
    if (this.paused) return;
    const nowMs = this.now().getTime();
    if (this.lastRefreshAt > 0 && nowMs - this.lastRefreshAt < maxAgeMs) return;
    await this.refresh();
  }

  async doRefresh() {
    const platform = this.platform;
    const nowMs = this.now().getTime();
    const prev = this._state;

    const gap = prev.at > 0 ? nowMs - prev.at : 0;
    const resumed = prev.at > 0 && (gap > this.gapMs || gap < 0); // 系统休眠唤醒或系统时间被调整
    if (resumed) this.logger?.info('检测到监控中断或系统时间变化，已重置失焦计时');

    let filter = null;
    let label = DEFAULT_LABEL;
    if (this.target) {
      label = this.target.processName ? this.target.processName.replace(/\.exe$/i, '') : this.target.pid ? `PID ${this.target.pid}` : '目标进程';
      filter = this.target.pid ? { pid: this.target.pid } : this.target.processName ? { processName: this.target.processName } : null;
      if (!filter && this.target.titleContains) {
        const hit = await this.safeCall('按标题查找目标', () => platform.findWindowByTitle?.(this.target.titleContains), null);
        filter = hit?.pid ? { pid: hit.pid } : { pid: -1 };
        label = this.target.titleContains;
      }
    }
    const processesRaw = await this.safeCall('进程列表', () => platform.findProcesses(filter), []);
    const processes = Array.isArray(processesRaw) ? processesRaw : [];
    const main = chooseMainProcess(processes);
    const running = !!main;
    const pids = processes.map(p => p.pid);
    const pidSet = new Set(pids);

    const [displaysRaw, foregroundRaw, systemRaw, devicesRaw] = await Promise.all([
      this.safeCall('显示器', () => platform.listDisplays(), prev.displays),
      this.safeCall('前台窗口', () => platform.getForeground(), null),
      this.safeCall('系统资源', () => platform.sampleSystem(), null),
      this.safeCall('输入设备', () => platform.listDevices(), prev.devices),
    ]);

    const displays = sanitizeDisplays(displaysRaw);
    const devices = sanitizeDevices(devicesRaw);
    const system = systemRaw ? normalizeResource(systemRaw) : { ...prev.system };

    let windowRaw = null;
    if (running) {
      windowRaw = await this.safeCall('游戏窗口', () => platform.findGameWindow(pids, main.pid, this.target?.titleContains ? { titleContains: this.target.titleContains } : undefined), null);
    }

    let game = null;
    let gameRaw = null;
    if (running) {
      gameRaw = await this.safeCall('游戏进程资源', () => platform.sampleProcess(main.pid), null);
      game = normalizeResource(gameRaw);
    }

    // 前台窗口
    let foreground = null;
    if (foregroundRaw && typeof foregroundRaw === 'object') {
      const isTarget = running && ((foregroundRaw.pid !== null && pidSet.has(foregroundRaw.pid)) ||
        (!!windowRaw && foregroundRaw.hwnd === windowRaw.hwnd));
      const rawTitle = typeof foregroundRaw.title === 'string' ? foregroundRaw.title : '';
      // 隐私：非目标窗口默认只暴露进程名，不暴露标题（标题可能包含网页、聊天或文档名称）。
      const title = isTarget || this.exposeForegroundTitle
        ? rawTitle
        : (typeof foregroundRaw.processName === 'string' && foregroundRaw.processName ? foregroundRaw.processName : '其他应用');
      foreground = {
        hwnd: foregroundRaw.hwnd ?? null,
        pid: foregroundRaw.pid ?? null,
        title,
        isFortnite: isTarget,
      };
    }

    // 游戏窗口
    let gameWindow = null;
    if (running && windowRaw && typeof windowRaw === 'object') {
      const rect = sanitizeRect(windowRaw.rect);
      const hwnd = windowRaw.hwnd ?? 0;
      const focused = !!(foreground && ((foreground.hwnd && hwnd && foreground.hwnd === hwnd) ||
        (windowRaw.focused === true && foreground.isFortnite)));
      const prevWin = prev.window;
      const same = prevWin && prevWin.hwnd === hwnd;
      const blurSince = focused ? null : (same && !resumed && typeof prevWin.blurSince === 'number' ? prevWin.blurSince : nowMs);
      const displayId = (Array.isArray(displays) && displays.find(d => d.id === windowRaw.displayId)?.id) ||
        displayIdForRect(rect, displays) || prevWin?.displayId || '';
      gameWindow = {
        hwnd,
        title: typeof windowRaw.title === 'string' ? windowRaw.title : '',
        rect,
        displayId,
        minimized: !!windowRaw.minimized,
        focused,
        responsive: windowRaw.responsive === true ? true : windowRaw.responsive === false ? false : null,
        topmost: !!windowRaw.topmost,
        blurSince,
      };
    }

    // 关键状态迁移日志
    const prevRunning = !!prev.process.running;
    if (!prevRunning && running) {
      this.logger?.info(`${label}进程已启动（PID ${main.pid}）`);
      this.emit('fortnite.process_started', { pid: main.pid });
    } else if (prevRunning && !running) {
      this.logger?.info(`${label}进程已退出`);
      this.emit('fortnite.process_exited', { pid: prev.process.pid });
    } else if (running && prev.process.pid !== main.pid) {
      this.logger?.info(`${label}主进程变更（PID ${prev.process.pid} → ${main.pid}）`);
      this.emit('fortnite.process_started', { pid: main.pid });
    }
    const prevHwnd = prev.window?.hwnd ?? null;
    const nextHwnd = gameWindow?.hwnd ?? null;
    if (!prevHwnd && nextHwnd) { this.logger?.info(`已找到${label}窗口`); this.emit('fortnite.window_found'); }
    else if (prevHwnd && !nextHwnd) { this.logger?.info(`${label}窗口已丢失`); this.emit('fortnite.window_lost'); }
    else if (prevHwnd && nextHwnd && prevHwnd !== nextHwnd) this.logger?.info(`${label}窗口句柄已变更`);
    if (gameWindow) {
      if (prev.window && prev.window.hwnd === gameWindow.hwnd) {
        if (!prev.window.minimized && gameWindow.minimized) this.logger?.info(`${label}窗口已最小化`);
        else if (prev.window.minimized && !gameWindow.minimized) this.logger?.info(`${label}窗口已恢复`);
        if (prev.window.responsive !== false && gameWindow.responsive === false) this.logger?.warn(`${label}窗口无响应`);
        if (prev.window.focused !== gameWindow.focused) {
          this.logger?.debug(gameWindow.focused ? `${label}窗口获得前台焦点` : `${label}窗口失去前台焦点`);
          this.emit('window.focus_changed', { focused: gameWindow.focused });
        }
      }
    }

    const prevIds = new Map(prev.devices.map(d => [d.id, d]));
    const nextIds = new Map(devices.map(d => [d.id, d]));
    if (prev.at > 0) {
      for (const [id, d] of nextIds) if (!prevIds.has(id)) this.emit('input.device_connected', { device: { id, kind: d.kind, name: d.name } });
      for (const [id, d] of prevIds) if (!nextIds.has(id)) this.emit('input.device_disconnected', { device: { id, kind: d.kind, name: d.name } });
    }

    const startedAt = main
      ? (main.startedAt instanceof Date ? toIso(main.startedAt) : (main.startedAt ? toIso(Date.parse(main.startedAt) || nowMs) : toIso(nowMs)))
      : null;

    this._state = {
      at: nowMs,
      process: {
        running,
        pid: main ? main.pid : null,
        name: main ? main.name || null : null,
        startedAt,
        pids,
      },
      window: gameWindow,
      foreground,
      system,
      game,
      displays,
      devices,
      label,
      extra: { threads: main?.threads ?? null, handles: gameRaw?.handles ?? null },
    };
    this.lastRefreshAt = nowMs;

    this.history.push({ at: toIso(nowMs), system: { ...system }, game: game ? { ...game } : null });
    if (this.history.length > this.historySize) this.history.splice(0, this.history.length - this.historySize);
  }

  /** 资源统计：当前值、平均值、峰值（基于内存中的采样历史）。 */
  resourceStats() {
    const stat = pick => {
      const values = this.history.map(item => pick(item)).filter(v => typeof v === 'number' && Number.isFinite(v));
      if (!values.length) return { current: null, average: null, peak: null };
      const sum = values.reduce((a, b) => a + b, 0);
      return { current: values[values.length - 1], average: round1(sum / values.length), peak: Math.max(...values) };
    };
    const state = this._state;
    return {
      at: toIso(state.at || this.now()),
      samples: this.history.length,
      system: {
        cpuPercent: stat(i => i.system?.cpuPercent),
        memoryMiB: stat(i => i.system?.memoryMiB),
        gpuPercent: stat(i => i.system?.gpuPercent),
      },
      game: state.process.running ? {
        cpuPercent: stat(i => i.game?.cpuPercent),
        memoryMiB: stat(i => i.game?.memoryMiB),
        gpuPercent: stat(i => i.game?.gpuPercent),
        threads: state.extra.threads,
        handles: state.extra.handles,
      } : null,
    };
  }
}
