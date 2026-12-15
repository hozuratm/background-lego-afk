import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Backend } from './src/app.mjs';
import { createHttpServer } from './src/http.mjs';
import { attachWebSocket } from './src/ws.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 默认数据目录：优先 backend/data；该目录不可写（如安装在 Program Files）时改用 %LOCALAPPDATA%。 */
export function resolveDataDir(preferred) {
  try {
    fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.W_OK);
    const probe = path.join(preferred, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, '');
    fs.rmSync(probe, { force: true });
    return preferred;
  } catch {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'GameWindowConsole', 'data');
  }
}

/**
 * 启动本地后端服务（仅监听 127.0.0.1）。
 * @param {{port?:number, host?:string, dataDir?:string, platform?:object, autoTick?:boolean, loggerOptions?:object}} options
 */
export async function startServer(options = {}) {
  const port = options.port ?? Number(process.env.GWC_PORT || 8765);
  const host = options.host ?? '127.0.0.1';
  const dataDir = options.dataDir ?? process.env.GWC_DATA_DIR ?? resolveDataDir(path.join(here, 'data'));
  const token = options.token ?? (process.env.GWC_TOKEN || null);
  const tickMs = options.tickMs ?? Math.min(5000, Math.max(250, Number(process.env.GWC_TICK_MS) || 500));
  const exposeForegroundTitle = options.exposeForegroundTitle ?? process.env.GWC_FOREGROUND_TITLES === '1';
  let platform = options.platform;
  let ownsPlatform = false;
  if (!platform) {
    const { Win32Platform } = await import('./src/platform/win32.mjs');
    platform = new Win32Platform();
    ownsPlatform = true;
  }
  const backend = new Backend({
    platform, dataDir, tickMs, exposeForegroundTitle, autoTick: options.autoTick !== false, loggerOptions: options.loggerOptions || {},
    ...(options.now ? { now: options.now } : {}),
    ...(typeof options.historySize === 'number' ? { historySize: options.historySize } : {}),
  });
  const server = createHttpServer(backend, { token });
  const ws = attachWebSocket(server, backend, { token });

  await new Promise((resolve, reject) => {
    const onError = error => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  await backend.start();
  backend.logger.info(`后端服务已启动：http://${host}:${actualPort}（事件：ws://${host}:${actualPort}/api/events）${token ? '，已启用访问令牌' : ''}`);

  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    ws.close();
    await new Promise(resolve => {
      server.close(() => resolve());
      // 关闭空闲 keep-alive 连接，避免等待
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      setTimeout(() => { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); resolve(); }, 500).unref();
    });
    backend.logger.info('后端服务已停止');
    backend.stop();
    if (ownsPlatform) platform.dispose?.();
  }

  return { server, backend, ws, platform, port: actualPort, host, close };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  let instance = null;
  let stopping = false;
  const shutdown = async code => {
    if (stopping) return;
    stopping = true;
    try { await instance?.close(); } catch { /* ignore */ }
    process.exit(code);
  };
  process.on('SIGINT', () => { void shutdown(0); });
  process.on('SIGTERM', () => { void shutdown(0); });
  // 由 Electron 主进程托管时（GWC_CONTROL_STDIN=1），通过 stdin 接收优雅关闭命令；
  // 父进程退出导致 stdin 关闭时同样优雅退出，避免残留后端进程占用端口。
  if (process.env.GWC_CONTROL_STDIN === '1') {
    let buffer = '';
    const onData = chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const command = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (command === 'shutdown') void shutdown(0);
      }
    };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.on('end', () => { void shutdown(0); });
    process.stdin.on('error', () => { void shutdown(0); });
    process.stdin.resume();
  }
  process.on('uncaughtException', error => {
    try { instance?.backend.logger.error(`未捕获异常：${error?.message || error}`); } catch { /* ignore */ }
    void shutdown(1);
  });
  process.on('unhandledRejection', reason => {
    try { instance?.backend.logger.error(`未处理的 Promise 拒绝：${reason?.message || reason}`); } catch { /* ignore */ }
  });
  startServer().then(result => {
    instance = result;
  }).catch(error => {
    const message = error?.code === 'EADDRINUSE'
      ? `端口已被占用：${process.env.GWC_PORT || 8765}`
      : `后端启动失败：${error?.message || error}`;
    process.stderr.write(message + '\n');
    process.exit(1);
  });
}
