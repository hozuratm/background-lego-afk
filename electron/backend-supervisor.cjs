'use strict';

/**
 * 后端进程管理器（不依赖 Electron，可单独用 Node 测试）。
 *
 * 职责：
 * - 用 Electron 自带的 Node 运行时（ELECTRON_RUN_AS_NODE=1 + process.execPath）启动后端，
 *   安装后的应用不依赖系统 Node；
 * - 启动前检查端口：被其他服务或另一个本服务实例占用时直接进入 failed，不误连；
 * - 启动后轮询 /api/health 并校验 service 名称，通过后才进入 ready；
 * - 异常退出时有限次数重启，超过上限进入 failed 并保留脱敏后的原因；
 * - 关闭时先通过 stdin 发送 shutdown 请求优雅退出，超时强杀，并等待端口释放；
 * - 所有状态原因与日志均不包含访问令牌。
 */

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');

const SERVICE_NAME = 'game-window-console-backend';
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8765;

function requestHealth({ host, port, timeoutMs = 1000 }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const req = http.get({
      host, port, path: '/api/health', headers: { 'X-Window-Console': '1' }, timeout: timeoutMs,
    }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size <= 65536) chunks.push(chunk);
      });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* 非 JSON */ }
        finish(resolve, { statusCode: res.statusCode, json });
      });
      res.on('error', error => finish(reject, error));
    });
    req.on('timeout', () => {
      const error = new Error('健康检查超时');
      error.code = 'ETIMEDOUT';
      req.destroy(error);
    });
    req.on('error', error => finish(reject, error));
  });
}

/** 探测端口上是否有服务在监听：true=有，false=空闲，null=无法确认。 */
function portListening(host, port, timeoutMs = 600) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(null));
    socket.once('error', error => finish(error.code === 'ECONNREFUSED' ? false : null));
  });
}

class BackendSupervisor extends EventEmitter {
  constructor(options = {}) {
    super();
    this.entry = options.entry;
    this.dataDir = options.dataDir;
    this.token = options.token || null;
    this.port = options.port ?? DEFAULT_PORT;
    this.host = options.host ?? DEFAULT_HOST;
    this.execPath = options.execPath ?? process.execPath;
    this.baseEnv = options.env ?? process.env;
    this.logger = options.logger ?? null;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 15000;
    this.pollIntervalMs = options.pollIntervalMs ?? 300;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 3000;
    this.maxRestarts = options.maxRestarts ?? 3;
    this.restartWindowMs = options.restartWindowMs ?? 60000;
    this.restartBackoffMs = options.restartBackoffMs ?? [500, 1000, 2000];
    this.spawnImpl = options.spawn ?? spawn;
    this.child = null;
    this.pid = null;
    this.state = 'stopped';
    this.reason = null;
    this.attempt = 0;
    this.gen = 0;
    this.stopping = false;
    this.stopPromise = null;
    this.restartTimes = [];
    this.timers = new Set();
    this.output = '';
    this.pendingReason = null;
  }

  status() {
    return { state: this.state, reason: this.reason, attempt: this.attempt, pid: this.pid };
  }

  sanitize(text) {
    let value = String(text ?? '');
    if (this.token) value = value.split(this.token).join('[已隐藏]');
    return value;
  }

  emitStatus() {
    try { this.emit('status', this.status()); } catch (error) { this.logger?.warn?.(`状态监听回调失败：${error?.message || error}`); }
  }

  setState(state, reason) {
    this.state = state;
    this.reason = reason ?? null;
    this.emitStatus();
  }

  /** 只记录脱敏后的末尾输出，用于失败诊断。 */
  appendOutput(chunk) {
    const text = chunk.toString('utf8');
    this.output = (this.output + text).slice(-4000);
  }

  outputTail() {
    const lines = this.sanitize(this.output).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!lines.length) return '';
    return lines.slice(-2).join('；').slice(0, 300);
  }

  delay(fn, ms) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.add(timer);
    return timer;
  }

  clearTimers() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  /** 启动（失败后再次调用等同于重试，会清空重启计数）。 */
  start() {
    if (this.state === 'starting' && !this.stopping) return;
    if (this.state === 'ready' && !this.stopping) return;
    if (this.stopping) return;
    this.restartTimes = [];
    this.attempt = 0;
    void this.launch();
  }

  /** 仅在后端处于 failed 状态时允许手动重试。 */
  retry() {
    if (this.stopping || this.state === 'starting' || this.state === 'ready') return this.status();
    this.restartTimes = [];
    this.attempt = 0;
    void this.launch();
    return this.status();
  }

  fail(reason) {
    this.clearTimers();
    this.child = null;
    this.pid = null;
    this.attempt = 0;
    this.setState('failed', this.sanitize(reason));
  }

  async launch() {
    const gen = ++this.gen;
    this.output = '';
    this.pendingReason = null;
    this.setState('starting', this.attempt > 0 ? `正在重启后端（第 ${this.attempt} 次）…` : '正在启动后端服务…');
    if (this.logger?.info) this.logger.info(this.attempt > 0 ? `正在重启后端（第 ${this.attempt} 次）` : '正在启动后端服务');

    if (!this.entry || !fs.existsSync(this.entry)) {
      this.fail(`未找到后端入口文件：${this.entry || '(未配置)'}`);
      return;
    }

    const listening = await portListening(this.host, this.port);
    if (gen !== this.gen || this.stopping) return;
    if (listening === true) {
      const probe = await requestHealth({ host: this.host, port: this.port, timeoutMs: 1200 }).catch(() => null);
      if (gen !== this.gen || this.stopping) return;
      const ours = !!probe && probe.statusCode === 200 && probe.json && probe.json.service === SERVICE_NAME;
      this.fail(ours
        ? `端口 ${this.port} 已被另一个后端实例占用，请先退出该实例后重试`
        : `端口 ${this.port} 已被其他服务占用，后端未启动`);
      return;
    }
    if (listening === null) {
      this.fail(`无法确认端口 ${this.port} 的占用状态（检测超时），后端未启动`);
      return;
    }

    const env = {
      ...this.baseEnv,
      ELECTRON_RUN_AS_NODE: '1',
      GWC_PORT: String(this.port),
      GWC_DATA_DIR: this.dataDir,
      GWC_CONTROL_STDIN: '1',
    };
    if (this.token) env.GWC_TOKEN = this.token;
    else delete env.GWC_TOKEN;

    let child;
    try {
      child = this.spawnImpl(this.execPath, [this.entry], {
        env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
    } catch (error) {
      this.fail(`无法启动后端进程：${error?.message || error}`);
      return;
    }
    this.child = child;
    this.pid = child.pid ?? null;
    this.emitStatus();

    child.on('error', error => {
      this.appendOutput(`\n${error?.message || error}`);
      this.onChildDone(gen, child, null, null);
    });
    child.stdout?.on('data', chunk => this.appendOutput(chunk));
    child.stderr?.on('data', chunk => this.appendOutput(chunk));
    child.stdin?.on('error', () => { /* 子进程已退出时忽略写入错误 */ });
    child.once('exit', (code, signal) => this.onChildDone(gen, child, code, signal));

    const deadline = Date.now() + this.readyTimeoutMs;
    while (gen === this.gen && !this.stopping && this.child === child) {
      const probe = await requestHealth({ host: this.host, port: this.port, timeoutMs: Math.min(1000, Math.max(200, deadline - Date.now())) }).catch(() => null);
      if (gen !== this.gen || this.stopping || this.child !== child) return;
      if (probe && probe.statusCode === 200 && probe.json && probe.json.service === SERVICE_NAME) {
        this.attempt = 0;
        this.output = '';
        this.pendingReason = null;
        this.setState('ready', null);
        if (this.logger?.info) this.logger.info(`后端已就绪（PID ${this.pid}）`);
        return;
      }
      if (Date.now() >= deadline) {
        this.pendingReason = `后端启动超时（${Math.round(this.readyTimeoutMs / 1000)} 秒内未通过健康检查）`;
        this.terminate(child);
        return;
      }
      await new Promise(resolve => this.delay(resolve, this.pollIntervalMs));
    }
  }

  terminate(child) {
    try { child.kill(); } catch { /* ignore */ }
  }

  onChildDone(gen, child, code, signal) {
    if (this.child !== child) return;
    this.child = null;
    this.pid = null;
    if (this.stopping) {
      this.emitStatus();
      return;
    }
    if (gen !== this.gen) return;
    const tail = this.outputTail();
    const reason = this.pendingReason ||
      (code !== null && code !== undefined
        ? `后端进程异常退出（退出码 ${code}）`
        : `后端进程异常退出（信号 ${signal ?? '未知'}）`);
    this.pendingReason = null;
    const detail = tail ? `${reason}：${tail}` : reason;
    this.scheduleRestart(detail);
  }

  scheduleRestart(detail) {
    const now = Date.now();
    this.restartTimes = this.restartTimes.filter(t => now - t < this.restartWindowMs);
    if (this.restartTimes.length >= this.maxRestarts) {
      this.fail(this.maxRestarts > 0
        ? `后端多次异常退出（已重启 ${this.maxRestarts} 次仍失败）：${detail}`
        : `后端启动失败：${detail}`);
      return;
    }
    this.restartTimes.push(now);
    this.attempt += 1;
    const backoff = this.restartBackoffMs[Math.min(this.attempt - 1, this.restartBackoffMs.length - 1)] ?? 1000;
    this.setState('starting', `后端异常退出，正在重启（第 ${this.attempt} 次）：${detail}`);
    if (this.logger?.warn) this.logger.warn(`后端异常退出，${backoff} ms 后第 ${this.attempt} 次重启：${detail}`);
    const gen = this.gen;
    this.delay(() => {
      if (gen !== this.gen || this.stopping) return;
      void this.launch();
    }, backoff);
  }

  async waitPortReleased(timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const listening = await portListening(this.host, this.port, 300);
      if (listening === false) return true;
      if (Date.now() >= deadline) return false;
      await new Promise(resolve => this.delay(resolve, 100));
    }
  }

  /** 优雅关闭：stdin 发送 shutdown，超时强杀，并等待端口释放。 */
  stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.doStop().finally(() => { this.stopPromise = null; });
    return this.stopPromise;
  }

  async doStop() {
    this.stopping = true;
    this.gen += 1;
    this.clearTimers();
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(killTimer);
          resolve();
        };
        child.once('exit', finish);
        try { child.stdin?.write('shutdown\n'); } catch { /* ignore */ }
        const killTimer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
          // 强杀后最多再等 1.5 秒，避免退出流程卡死
          setTimeout(finish, 1500).unref?.();
        }, this.stopTimeoutMs);
      });
    }
    this.child = null;
    this.pid = null;
    this.stopping = false;
    this.attempt = 0;
    const released = await this.waitPortReleased(2000);
    this.setState('stopped', released ? null : `端口 ${this.port} 在关闭后仍被占用`);
    return { portReleased: released };
  }
}

module.exports = { BackendSupervisor, SERVICE_NAME, requestHealth, portListening };
