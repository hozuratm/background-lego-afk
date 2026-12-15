import path from 'node:path';
import { AppError, badRequest, conflict, notFound } from './core/errors.mjs';
import { EventBus } from './core/events.mjs';
import { Logger } from './core/logger.mjs';
import { Monitor } from './core/monitor.mjs';
import { NoticeService } from './core/notices.mjs';
import { RuleEngine } from './core/rules.mjs';
import { AutomationManager } from './core/automation.mjs';
import { ConfigStore, RuleStore, ensureDir } from './core/store.mjs';
import { validateLayout, validateLevelFilter, validateTarget } from './core/validation.mjs';

const RESOURCE_KINDS = new Set(['cpu_high', 'memory_high', 'gpu_high']);

const copyResources = r => (r ? { cpuPercent: r.cpuPercent, memoryMiB: r.memoryMiB, gpuPercent: r.gpuPercent } : null);

export const toGameWindow = w => (w ? {
  displayId: w.displayId,
  rect: { ...w.rect },
  minimized: w.minimized,
  focused: w.focused,
  responsive: w.responsive,
  topmost: w.topmost,
} : null);

/** 根据当前进程、窗口、前台与设备状态计算输入冲突提示。 */
export function computeInputForeground(state) {
  const win = state.window;
  const fg = state.foreground;
  if (!state.process?.running || !win) return { possibleConflict: null, message: '未检测到堡垒之夜窗口' };
  if (fg && fg.isFortnite) return { possibleConflict: false, message: null };
  if (!fg) return { possibleConflict: null, message: '系统未提供前台窗口信息' };
  const title = fg.title || '未命名窗口';
  if (win.minimized) return { possibleConflict: true, message: '堡垒之夜窗口已最小化，后台输入可能不可用。' };
  const controllers = (state.devices || []).filter(d => d.kind === 'controller' && d.connected !== false);
  if (controllers.length === 0) {
    return {
      possibleConflict: true,
      message: `当前前台窗口为「${title}」，堡垒之夜已失焦；未检测到手柄，键盘与鼠标输入由前台窗口接收。`,
    };
  }
  return { possibleConflict: true, message: `当前前台窗口为「${title}」，堡垒之夜失焦后可能无法接收手柄输入。` };
}

/** 将平台层抛出的原始错误转换为统一的 AppError。 */
function wrapPlatformError(error, code, fallbackMessage) {
  if (error instanceof AppError) return error;
  return new AppError(409, code, `${fallbackMessage}${error?.message ? `：${error.message}` : ''}`);
}

/**
 * 后端核心编排：配置、规则、监控、提醒、自动挂机与事件总线。
 * 通过注入的 platform 抽象与 Windows 解耦，便于自动化测试。
 */
export class Backend {
  constructor({
    platform, dataDir, now = () => new Date(), tickMs = 500, historySize = 300,
    autoTick = true, loggerOptions = {}, exposeForegroundTitle = false,
  }) {
    if (!platform) throw new Error('Backend requires a platform implementation');
    this.platform = platform;
    this.dataDir = dataDir;
    this.now = now;
    this.tickMs = tickMs;
    this.autoTick = autoTick;
    ensureDir(dataDir);
    const logsDir = path.join(dataDir, 'logs');
    this.logger = new Logger({ level: 'info', dir: logsDir, now, flushMs: 250, ...loggerOptions });
    this.configStore = new ConfigStore({ file: path.join(dataDir, 'config.json'), logger: this.logger });
    this.logger.setLevel(this.configStore.get().logLevel);
    this.ruleStore = new RuleStore({ file: path.join(dataDir, 'rules.json'), logger: this.logger });
    this.bus = new EventBus({ now });
    this.monitor = new Monitor({
      platform, logger: this.logger, now, historySize, exposeForegroundTitle,
      onEvent: (type, extra) => this.bus.emit(type, extra),
    });
    this.notices = new NoticeService({ bus: this.bus, configStore: this.configStore, platform, logger: this.logger, now });
    this.ruleEngine = new RuleEngine({
      ruleStore: this.ruleStore, monitor: this.monitor, logger: this.logger, now,
      onNotice: notice => {
        const created = this.notices.create(notice);
        if (RESOURCE_KINDS.has(notice.kind)) this.bus.emit('resource.threshold_exceeded', { notice: created });
      },
    });
    this.automation = new AutomationManager({
      platform, monitor: this.monitor, bus: this.bus, logger: this.logger, now,
    });
    this.timer = null;
    this.ticking = false;
    this.windowQueue = Promise.resolve();
  }

  /** 窗口操作互斥执行，避免并发请求交错造成位置校验互相干扰。 */
  runExclusive(task) {
    const run = this.windowQueue.then(task, task);
    this.windowQueue = run.catch(() => {});
    return run;
  }

  /** 供 HTTP 层在读取状态前调用，确保缓存足够新，并检查任务目标是否仍然有效。 */
  async fresh(maxAgeMs = 1000) {
    await this.monitor.ensureFresh(maxAgeMs);
    this.automation.checkTarget(this.monitor.state);
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.monitor.refresh();
      this.automation.checkTarget(this.monitor.state);
      this.ruleEngine.check(this.now().getTime());
    } catch (error) {
      this.logger.error(`监控循环异常：${error?.message || error}`);
    } finally {
      this.ticking = false;
    }
  }

  async start() {
    await this.tick();
    if (this.autoTick && !this.timer) {
      this.timer = setInterval(() => { void this.tick(); }, this.tickMs);
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try { this.automation.shutdown(); } catch { /* ignore */ }
    try { this.platform.dispose?.(); } catch { /* ignore */ }
    try { this.logger.close(); } catch { /* ignore */ }
  }

  // ---------- 进程 / 窗口 ----------

  async requireGameWindow() {
    const valid = hwnd => typeof this.platform.isWindowValid !== 'function' || this.platform.isWindowValid(hwnd);
    let win = this.monitor.state.window;
    if (win && valid(win.hwnd)) return win;
    await this.monitor.refresh({ force: true });
    win = this.monitor.state.window;
    if (!win || !valid(win.hwnd)) throw notFound('TARGET_NOT_FOUND', '未找到游戏窗口');
    return win;
  }

  applyLayout(body) {
    return this.runExclusive(() => this.applyLayoutNow(body));
  }

  windowOp(action, body) {
    return this.runExclusive(() => this.windowOpNow(action, body));
  }

  async applyLayoutNow(body) {
    await this.monitor.refresh({ force: true });
    const layout = validateLayout(body, this.monitor.state.displays);
    const win = await this.requireGameWindow();
    let failure = null;
    try {
      await this.platform.layoutWindow(win.hwnd, layout.rect, layout.activate);
    } catch (error) {
      failure = wrapPlatformError(error, 'WINDOW_OPERATION_FAILED', '窗口布局调整失败');
    }
    if (!failure) {
      const r = layout.rect;
      this.logger.info(`已应用窗口布局：显示器 ${layout.displayId}，位置 (${r.x}, ${r.y})，尺寸 ${r.width}×${r.height}，激活=${layout.activate}`);
    }
    await this.monitor.refresh({ force: true });
    if (failure) throw failure;
  }

  async windowOpNow(action, body) {
    await this.monitor.refresh({ force: true });
    const win = await this.requireGameWindow();
    let failure = null;
    try {
      if (action === 'minimize') {
        await this.platform.minimizeWindow(win.hwnd);
        this.logger.info('已最小化堡垒之夜窗口');
      } else if (action === 'restore') {
        await this.platform.restoreWindow(win.hwnd);
        this.logger.info('已请求恢复堡垒之夜窗口');
      } else if (action === 'topmost') {
        if (typeof body?.enabled !== 'boolean') throw badRequest('INVALID_PARAM', 'enabled 必须为布尔值');
        await this.platform.setTopmost(win.hwnd, body.enabled);
        this.logger.info(body.enabled ? '已将堡垒之夜窗口置顶' : '已取消堡垒之夜窗口置顶');
      }
    } catch (error) {
      failure = wrapPlatformError(error, 'WINDOW_OPERATION_FAILED', '窗口操作失败');
    }
    await this.monitor.refresh({ force: true });
    if (failure) throw failure;
  }

  // ---------- 资源历史 ----------

  resourceHistory(limit) {
    return this.monitor.history.slice(-limit).reverse().map(item => ({
      at: item.at,
      system: copyResources(item.system),
      game: copyResources(item.game),
    }));
  }

  // ---------- 规则 ----------

  listRules() {
    return this.ruleStore.list().map(rule => ({ ...rule, lastTriggeredAt: this.ruleEngine.lastTriggeredAt(rule.id) }));
  }

  addRule(body) {
    const rule = this.ruleStore.add(body);
    this.ruleEngine.resetRule(rule.id);
    this.logger.info(`已新增规则：${rule.kind}`);
    return { ...rule, lastTriggeredAt: null };
  }

  updateRule(id, body) {
    const rule = this.ruleStore.update(id, body);
    this.ruleEngine.resetRule(id);
    this.logger.info(`已更新规则：${rule.kind}`);
    return { ...rule, lastTriggeredAt: this.ruleEngine.lastTriggeredAt(id) };
  }

  deleteRule(id) {
    this.ruleStore.remove(id);
    this.ruleEngine.resetRule(id, { forget: true });
    this.logger.info('已删除规则');
  }

  // ---------- 配置 ----------

  getConfig() { return this.configStore.get(); }

  saveConfig(body) {
    const saved = this.configStore.save(body);
    this.logger.info('配置已保存');
    return saved;
  }

  // ---------- 日志 ----------

  listLogs({ limit = 200, level = null } = {}) {
    return this.logger.list({ limit, level: validateLevelFilter(level) });
  }

  exportLogs(level) {
    const filter = validateLevelFilter(level);
    return this.logger.export(filter);
  }

  clearLogs({ files = false } = {}) {
    this.logger.clear({ files });
  }

  // ---------- 监控控制 ----------

  monitorStatus() {
    const t = this.monitor.target;
    return { paused: this.monitor.paused, target: t ? { ...t } : null, tickMs: this.tickMs };
  }

  pauseMonitor() {
    this.monitor.pause();
    return this.monitorStatus();
  }

  resumeMonitor() {
    this.monitor.resume();
    void this.monitor.refresh({ force: true });
    return this.monitorStatus();
  }

  setMonitorTarget(body) {
    if (this.automation.current) throw conflict('AUTOMATION_RUNNING', '后台输入任务运行中，请先停止任务再切换监控目标');
    const target = validateTarget(body);
    this.monitor.setTarget(target);
    return this.monitorStatus();
  }

  resourceStats() {
    return this.monitor.resourceStats();
  }
}
