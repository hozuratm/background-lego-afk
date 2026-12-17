import { AppError, badRequest, conflict, notFound } from './errors.mjs';
import { toIso, uuid } from './util.mjs';
import { validateAutomationProfile } from './validation.mjs';

const MISS_LIMIT = 3;

const describeInput = input => input.kind === 'keyboard'
  ? `键盘按键 ${input.code}`
  : input.kind === 'alternate'
    ? `左右交替按键（左 ${input.leftCode} / 右 ${input.rightCode}）`
    : input.kind === 'cycle'
      ? `循环交替按键（${input.codes.join(' → ')}）`
      : input.kind === 'macro'
        ? `键盘鼠标操作（共 ${input.steps.length} 步）`
        : `手柄${input.side === 'left' ? '左' : '右'}摇杆 (${input.x}, ${input.y})`;

/**
 * 自动挂机 / 后台输入任务管理。
 *
 * 约束（与 API.md 一致）：
 * - 同一目标只允许一个任务；重复启动返回 409。
 * - 仅在平台声明可独立向目标窗口投递输入时才报告 supported，绝不自动改为全局前台输入。
 * - 目标退出、窗口变更时取消任务；停止、超时或异常时释放按键并将摇杆归中。
 * - 每次状态变化推送 automation_changed 事件；运行时限由后端计时器控制。
 */
export class AutomationManager {
  constructor({ platform, monitor, bus, logger = null, now = () => new Date(), setTimer = setTimeout, clearTimer = clearTimeout }) {
    this.platform = platform;
    this.monitor = monitor;
    this.bus = bus;
    this.logger = logger;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.current = null;
    this.state = 'idle';
    this.message = null;
    this.lastRunId = null;
  }

  get background() {
    return this.platform.background || {};
  }

  supportedNow() {
    const bg = this.background;
    const win = this.monitor.state.window;
    return bg.supported === true && !!win && win.responsive !== false;
  }

  status() {
    if (this.current && this.now().getTime() >= this.current.endsAtMs) {
      this.finish('idle', '已达到运行时限');
    }
    const running = !!this.current;
    const supported = this.supportedNow();
    let message = running ? '后台任务运行中' : this.message;
    if (!running && !supported && !message) {
      const bg = this.background;
      if (bg.supported !== true) message = bg.reason || '当前后端不支持后台输入投递';
      else if (!this.monitor.state.window) message = '未检测到堡垒之夜窗口';
      else message = '目标窗口当前不可投递';
    }
    return {
      supported,
      state: running ? 'running' : this.state,
      runId: running ? this.current.runId : null,
      message: message ?? null,
      endsAt: running ? toIso(this.current.endsAtMs) : null,
    };
  }

  emitChanged() {
    this.bus?.emit('automation_changed');
  }

  start(profileInput) {
    const profile = validateAutomationProfile(profileInput);
    if (this.current) throw conflict('AUTOMATION_RUNNING', '已有运行中的任务');
    const bg = this.background;
    if (bg.supported !== true) throw badRequest('UNSUPPORTED_BACKGROUND_INPUT', bg.reason || '当前后端不支持后台输入投递');
    if (profile.input.kind === 'keyboard' && bg.supportsKeyboard !== true) {
      throw badRequest('UNSUPPORTED_INPUT', bg.keyboardReason || '当前后端不支持后台键盘按键投递');
    }
    if (profile.input.kind === 'macro') {
      const needsKey = profile.input.steps.some(step => step.type === 'key');
      const needsMouse = profile.input.steps.some(step => step.type === 'mouse');
      if (needsKey && bg.supportsKeyboard !== true) {
        throw badRequest('UNSUPPORTED_INPUT', bg.keyboardReason || '当前后端不支持后台键盘按键投递');
      }
      if (needsMouse && bg.supportsMouse !== true) {
        throw badRequest('UNSUPPORTED_INPUT', bg.mouseReason || '当前后端不支持后台鼠标按键投递');
      }
    }
    if (profile.input.kind === 'stick' && bg.supportsStick !== true) {
      throw badRequest('UNSUPPORTED_INPUT', bg.stickReason || '当前后端不支持后台手柄摇杆投递：需要虚拟手柄驱动');
    }
    if (this.monitor.target) throw conflict('AUTOMATION_TARGET_NOT_ALLOWED', '后台输入仅支持自动识别的游戏窗口，请先恢复自动目标');
    const win = this.monitor.state.window;
    if (!win) throw notFound('TARGET_NOT_FOUND', '未找到游戏窗口');
    if (win.responsive === false) throw conflict('TARGET_UNRESPONSIVE', '目标窗口无响应，无法启动任务');

    const nowMs = this.now().getTime();
    const run = {
      runId: `run-${uuid()}`,
      hwnd: win.hwnd,
      profile,
      endsAtMs: nowMs + profile.durationSeconds * 1000,
      pressed: null,
      holdTimer: null,
      intervalTimer: null,
      endTimer: null,
    };
    this.current = run;
    this.lastRunId = run.runId;
    this.state = 'idle';
    this.message = '后台任务运行中';
    this.logger?.info(`已启动后台输入任务（${describeInput(profile.input)}，保持 ${profile.holdMs} ms，间隔 ${profile.intervalMs} ms，时限 ${profile.durationSeconds} 秒）`);

    try {
      this.press(run);
    } catch (error) {
      this.finish('error', `输入投递失败：${error?.message || error}`);
      if (error instanceof AppError) throw error;
      throw new AppError(409, 'INPUT_DELIVERY_FAILED', `无法向目标窗口投递输入：${error?.message || error}`);
    }
    run.endTimer = this.setTimer(() => {
      if (this.current === run) this.finish('idle', '已达到运行时限');
    }, profile.durationSeconds * 1000);
    this.scheduleNext(run);
    this.emitChanged();
    return this.status();
  }

  scheduleNext(run) {
    run.intervalTimer = this.setTimer(() => this.loop(run), run.profile.intervalMs);
  }

  loop(run) {
    if (this.current !== run) return;
    if (this.now().getTime() >= run.endsAtMs) return;
    try {
      this.press(run);
    } catch (error) {
      this.finish('error', `输入投递失败：${error?.message || error}`);
      return;
    }
    this.scheduleNext(run);
  }

  press(run) {
    const bg = this.background;
    const input = run.profile.input;
    if (input.kind === 'keyboard' || input.kind === 'alternate' || input.kind === 'cycle') {
      if (typeof bg.keyDown !== 'function') throw new Error('键盘投递不可用');
      let code = input.code;
      if (input.kind === 'alternate') {
        // 左右交替：首次向左，之后每次按下切换方向；松开后等待间隔再按下另一个方向。
        code = run.alternateNext === 'right' ? input.rightCode : input.leftCode;
        run.alternateNext = run.alternateNext === 'right' ? 'left' : 'right';
      } else if (input.kind === 'cycle') {
        // 多键循环：按 codes 顺序依次按下（如 左→右→前→后→空格），最后一个之后回到第一个。
        const index = run.cycleIndex || 0;
        code = input.codes[index % input.codes.length];
        run.cycleIndex = (index + 1) % input.codes.length;
      }
      bg.keyDown(run.hwnd, code);
      run.pressed = { kind: 'keyboard', code };
    } else if (input.kind === 'macro') {
      // 键盘鼠标操作序列：按录制顺序逐步投递（按键或鼠标左/右/中键），最后一步之后回到第一步循环。
      const index = run.macroIndex || 0;
      const step = input.steps[index % input.steps.length];
      run.macroIndex = (index + 1) % input.steps.length;
      if (step.type === 'key') {
        if (typeof bg.keyDown !== 'function') throw new Error('键盘投递不可用');
        bg.keyDown(run.hwnd, step.code);
        run.pressed = { kind: 'keyboard', code: step.code };
      } else {
        if (typeof bg.mouseDown !== 'function') throw new Error('鼠标投递不可用');
        bg.mouseDown(run.hwnd, step.button);
        run.pressed = { kind: 'mouse', button: step.button };
      }
    } else {
      if (typeof bg.stick !== 'function') throw new Error('摇杆投递不可用');
      bg.stick(run.hwnd, input.side, input.x, input.y);
      run.pressed = { kind: 'stick', side: input.side };
    }
    const remaining = Math.max(0, run.endsAtMs - this.now().getTime());
    const hold = Math.min(run.profile.holdMs, remaining);
    run.holdTimer = this.setTimer(() => {
      if (this.current === run) this.release(run);
    }, hold);
  }

  release(run) {
    if (run.holdTimer) {
      this.clearTimer(run.holdTimer);
      run.holdTimer = null;
    }
    const pressed = run.pressed;
    run.pressed = null;
    if (!pressed) return;
    const bg = this.background;
    try {
      if (pressed.kind === 'keyboard') {
        if (typeof bg.keyUp === 'function') bg.keyUp(run.hwnd, pressed.code);
      } else if (pressed.kind === 'mouse') {
        if (typeof bg.mouseUp === 'function') bg.mouseUp(run.hwnd, pressed.button);
      } else if (typeof bg.stickReset === 'function') {
        bg.stickReset(run.hwnd, pressed.side);
      }
    } catch (error) {
      this.logger?.warn(`释放任务输入失败：${error?.message || error}`);
    }
  }

  finish(state, message) {
    const run = this.current;
    if (!run) {
      this.state = state;
      this.message = message;
      return;
    }
    if (run.holdTimer) this.clearTimer(run.holdTimer);
    if (run.intervalTimer) this.clearTimer(run.intervalTimer);
    if (run.endTimer) this.clearTimer(run.endTimer);
    run.holdTimer = run.intervalTimer = run.endTimer = null;
    this.release(run);
    this.current = null;
    this.lastRunId = run.runId;
    this.state = state;
    this.message = message;
    this.logger?.info(`后台输入任务已结束：${message}`);
    this.emitChanged();
  }

  stop(runId) {
    if (typeof runId !== 'string' || !runId) throw badRequest('INVALID_RUN_ID', '缺少任务编号 runId');
    if (this.current && this.now().getTime() >= this.current.endsAtMs) {
      this.finish('idle', '已达到运行时限');
    }
    if (this.current) {
      if (this.current.runId !== runId) throw conflict('RUN_MISMATCH', '任务已结束或已变更');
      this.finish('idle', '已停止');
      return this.status();
    }
    if (this.lastRunId === runId) return this.status();
    throw conflict('RUN_MISMATCH', '任务已结束或已变更');
  }

  /** 每次监控刷新后调用：目标进程退出或窗口句柄变更时取消任务。 */
  checkTarget(state) {
    const run = this.current;
    if (!run || !state) return;
    const win = state.window;
    if (!state.process?.running) {
      this.finish('error', '目标窗口已关闭或变更，任务已取消');
      return;
    }
    // 窗口枚举偶发失败时给予宽限：连续 3 次检查都找不到原窗口才取消。
    if (!win || win.hwnd !== run.hwnd) {
      run.misses = (run.misses || 0) + 1;
      if (run.misses >= MISS_LIMIT) this.finish('error', '目标窗口已关闭或变更，任务已取消');
    } else {
      run.misses = 0;
    }
  }

  shutdown() {
    if (this.current) this.finish('idle', '服务正在关闭，任务已停止');
  }
}
