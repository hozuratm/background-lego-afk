import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';

export const ALLOWED_ORIGINS = new Set(['http://127.0.0.1:5173', 'game-console://app']);

/** 判断 Origin 是否允许。非浏览器客户端（无 Origin）允许，浏览器来源必须在白名单内。 */
export function isOriginAllowed(origin) {
  return origin === undefined || origin === null || ALLOWED_ORIGINS.has(origin);
}

/** Host 头必须是回环地址，防止 DNS 重绑定。 */
export function hostAllowed(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader) return false;
  const host = hostHeader.trim().toLowerCase();
  if (host.startsWith('[')) return host.startsWith('[::1]');
  const name = host.split(':')[0];
  return name === '127.0.0.1' || name === 'localhost';
}

/** 常量时间比较访问令牌。 */
export function tokenMatches(expected, given) {
  if (typeof expected !== 'string' || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(expected).digest();
  const b = crypto.createHash('sha256').update(given).digest();
  return crypto.timingSafeEqual(a, b);
}

function rejectUpgrade(socket, status, text) {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch { /* ignore */ }
  socket.destroy();
}

/**
 * 在 HTTP 服务器上挂载 /api/events WebSocket。
 * 握手独立检查 Origin；断线重连由前端负责（前端指数退避）。
 */
export function attachWebSocket(server, backend, { path = '/api/events', heartbeatMs = 30000, token = null, maxClients = 16 } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const alive = new WeakSet();

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    let query = null;
    try {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      pathname = parsed.pathname;
      query = parsed.searchParams;
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (pathname !== path) {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    if (!isOriginAllowed(req.headers.origin)) {
      backend.logger.warn(`拒绝来自不允许来源的 WebSocket 连接：${req.headers.origin}`);
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (!hostAllowed(req.headers.host)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (token) {
      const header = req.headers.authorization;
      const given = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : (query?.get('token') || '');
      if (!tokenMatches(token, given)) {
        rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }
    }
    if (wss.clients.size >= maxClients) {
      backend.logger.warn('WebSocket 连接数已达上限，已拒绝新的连接');
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', ws => {
    alive.add(ws);
    backend.bus.addClient(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('message', () => { /* 事件通道仅用于服务端推送，忽略客户端消息 */ });
    ws.on('close', () => {
      alive.delete(ws);
      backend.bus.removeClient(ws);
    });
    ws.on('error', () => {
      alive.delete(ws);
      backend.bus.removeClient(ws);
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        try { ws.terminate(); } catch { /* ignore */ }
        backend.bus.removeClient(ws);
        continue;
      }
      alive.delete(ws);
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, heartbeatMs);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  return {
    wss,
    close() {
      clearInterval(heartbeat);
      backend.bus.closeAll(1001, 'server shutdown');
      try { wss.close(); } catch { /* ignore */ }
    },
  };
}
