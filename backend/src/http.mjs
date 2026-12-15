import http from 'node:http';
import { AppError, badRequest, forbidden, notFound } from './core/errors.mjs';
import { parseLimit } from './core/validation.mjs';
import { hostAllowed, isOriginAllowed, tokenMatches } from './ws.mjs';
import { computeInputForeground, toGameWindow } from './app.mjs';

const MAX_BODY_BYTES = 1024 * 1024;

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(new AppError(413, 'PAYLOAD_TOO_LARGE', '请求体过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (size === 0) { resolve({}); return; }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new AppError(400, 'INVALID_JSON', '请求体不是有效的 JSON'));
      }
    });
    req.on('error', error => reject(error));
  });
}

function sendJson(res, status, value) {
  const payload = Buffer.from(JSON.stringify(value), 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', payload.length);
  res.setHeader('Cache-Control', 'no-store');
  res.end(payload);
}

function sendDownloadJson(res, value, filename) {
  const payload = Buffer.from(JSON.stringify(value, null, 2), 'utf8');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', payload.length);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(payload);
}

function sendNoContent(res) {
  res.statusCode = 204;
  res.end();
}

function sendError(backend, res, error) {
  if (res.headersSent || res.writableEnded) {
    try { res.end(); } catch { /* ignore */ }
    return;
  }
  if (error instanceof AppError) {
    sendJson(res, error.status, { code: error.code, message: error.message });
    return;
  }
  backend.logger.error(`请求处理失败：${error?.message || error}`);
  sendJson(res, 500, { code: 'INTERNAL_ERROR', message: '服务内部错误' });
}

function decodeSegment(segment) {
  try {
    const value = decodeURIComponent(segment);
    if (!value) throw new Error('empty');
    return value;
  } catch {
    throw badRequest('INVALID_PATH', '路径参数格式无效');
  }
}

const resourceCopy = r => (r ? { cpuPercent: r.cpuPercent, memoryMiB: r.memoryMiB, gpuPercent: r.gpuPercent } : null);

/** 构建路由表。每个处理器返回 { json } / { download } / { noContent } 或直接写入 res。 */
function buildRoutes(backend) {
  const fresh = () => backend.fresh();

  return [
    ['GET', /^\/api\/health$/, async () => ({
      json: { ok: true, service: 'game-window-console-backend', time: backend.now().toISOString() },
    })],

    // ---------- 进程与窗口 ----------
    ['GET', /^\/api\/fortnite\/status$/, async () => {
      await fresh();
      const p = backend.monitor.state.process;
      return { json: { running: !!p.running, startedAt: p.running ? p.startedAt : null } };
    }],
    ['GET', /^\/api\/fortnite\/window$/, async () => {
      await fresh();
      return { json: toGameWindow(backend.monitor.state.window) };
    }],
    ['GET', /^\/api\/foreground-window$/, async () => {
      await fresh();
      const fg = backend.monitor.state.foreground;
      return { json: fg ? { title: fg.title, isFortnite: !!fg.isFortnite } : null };
    }],
    ['GET', /^\/api\/system\/displays$/, async () => {
      await fresh();
      return { json: backend.monitor.state.displays.map(d => ({ ...d, workArea: { ...d.workArea } })) };
    }],
    ['POST', /^\/api\/window\/layout$/, async ({ body }) => {
      await backend.applyLayout(body);
      return { noContent: true };
    }],
    ['POST', /^\/api\/window\/minimize$/, async () => {
      await backend.windowOp('minimize');
      return { noContent: true };
    }],
    ['POST', /^\/api\/window\/restore$/, async () => {
      await backend.windowOp('restore');
      return { noContent: true };
    }],
    ['POST', /^\/api\/window\/topmost$/, async ({ body }) => {
      await backend.windowOp('topmost', body);
      return { noContent: true };
    }],

    // ---------- 资源监控 ----------
    ['GET', /^\/api\/system\/resources$/, async () => {
      await fresh();
      return { json: resourceCopy(backend.monitor.state.system) };
    }],
    ['GET', /^\/api\/fortnite\/resources$/, async () => {
      await fresh();
      const game = backend.monitor.state.game;
      return { json: game ? resourceCopy(game) : null };
    }],
    ['GET', /^\/api\/fortnite\/resources\/stats$/, async () => {
      await fresh();
      return { json: backend.resourceStats() };
    }],
    ['GET', /^\/api\/fortnite\/resources\/history$/, async ({ url }) => {
      const limit = parseLimit(url.searchParams.get('limit'), { fallback: 300, min: 1, max: 1000 });
      await fresh();
      return { json: backend.resourceHistory(limit) };
    }],

    // ---------- 监控控制 ----------
    ['GET', /^\/api\/monitor$/, async () => ({ json: backend.monitorStatus() })],
    ['POST', /^\/api\/monitor\/pause$/, async () => ({ json: backend.pauseMonitor() })],
    ['POST', /^\/api\/monitor\/resume$/, async () => ({ json: backend.resumeMonitor() })],
    ['PUT', /^\/api\/monitor\/target$/, async ({ body }) => ({ json: backend.setMonitorTarget(body) })],
    ['DELETE', /^\/api\/monitor\/target$/, async () => ({ json: backend.setMonitorTarget(null) })],

    // ---------- 输入设备 ----------
    ['GET', /^\/api\/input\/devices$/, async () => {
      await fresh();
      return { json: backend.monitor.state.devices.map(d => ({ ...d })) };
    }],
    ['GET', /^\/api\/input\/foreground$/, async () => {
      await fresh();
      return { json: computeInputForeground(backend.monitor.state) };
    }],
    ['GET', /^\/api\/input\/automation$/, async () => {
      await fresh();
      return { json: backend.automation.status() };
    }],
    ['POST', /^\/api\/input\/automation\/start$/, async ({ body }) => {
      await fresh();
      return { json: backend.automation.start(body) };
    }],
    ['POST', /^\/api\/input\/automation\/stop$/, async ({ body }) => {
      await fresh();
      return { json: backend.automation.stop(body?.runId) };
    }],

    // ---------- 规则 ----------
    ['GET', /^\/api\/rules$/, async () => ({ json: backend.listRules() })],
    ['POST', /^\/api\/rules$/, async ({ body }) => ({ json: backend.addRule(body) })],
    ['PUT', /^\/api\/rules\/([^/]+)$/, async ({ params, body }) => ({
      json: backend.updateRule(decodeSegment(params[0]), body),
    })],
    ['DELETE', /^\/api\/rules\/([^/]+)$/, async ({ params }) => {
      backend.deleteRule(decodeSegment(params[0]));
      return { noContent: true };
    }],

    // ---------- 通知 ----------
    ['GET', /^\/api\/notifications\/history$/, async ({ url }) => {
      const limit = parseLimit(url.searchParams.get('limit'), { fallback: 100, min: 1, max: 100 });
      return { json: backend.notices.list(limit) };
    }],
    ['POST', /^\/api\/notifications\/test$/, async () => {
      await fresh();
      const notice = backend.notices.create({
        kind: 'window_blur', severity: 'warn', message: '测试提醒：通知通道工作正常',
      });
      return { json: notice };
    }],

    // ---------- 配置 ----------
    ['GET', /^\/api\/config$/, async () => ({ json: backend.getConfig() })],
    ['PUT', /^\/api\/config$/, async ({ body }) => ({ json: backend.saveConfig(body) })],
    ['POST', /^\/api\/config\/import$/, async ({ body }) => ({ json: backend.saveConfig(body) })],
    ['POST', /^\/api\/config\/export$/, async () => ({
      download: backend.getConfig(), filename: 'window-console-config.json',
    })],

    // ---------- 日志 ----------
    ['GET', /^\/api\/logs$/, async ({ url }) => {
      const limit = parseLimit(url.searchParams.get('limit'), { fallback: 200, min: 1, max: 1000 });
      const level = url.searchParams.get('level');
      return { json: backend.listLogs({ limit, level }) };
    }],
    ['DELETE', /^\/api\/logs$/, async ({ url }) => {
      backend.clearLogs({ files: url.searchParams.get('files') === 'true' });
      return { noContent: true };
    }],
    ['POST', /^\/api\/logs\/export$/, async ({ body }) => ({
      download: backend.exportLogs(body?.level ?? null), filename: 'window-console-logs.json',
    })],
  ];
}

export function createHttpServer(backend, { token = null } = {}) {
  const routes = buildRoutes(backend);

  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => sendError(backend, res, error));
  });
  // 本地服务不需要长时间占用连接：限制请求头与请求体的接收时间。
  server.headersTimeout = 10000;
  server.requestTimeout = 30000;

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://127.0.0.1');
    } catch {
      throw badRequest('INVALID_URL', '请求地址无效');
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !isOriginAllowed(origin)) {
      throw forbidden('FORBIDDEN_ORIGIN', '不允许的请求来源');
    }
    if (origin !== undefined) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      if (req.headers['access-control-request-private-network'] === 'true') {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
    }

    if (!hostAllowed(req.headers.host)) throw forbidden('FORBIDDEN_HOST', '不允许的主机名');

    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'X-Window-Console, Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
      sendNoContent(res);
      return;
    }

    if (req.headers['x-window-console'] !== '1') throw forbidden('FORBIDDEN', '缺少本地客户端请求标记');
    // 配置了访问令牌（GWC_TOKEN）时，除健康检查外都必须携带 Authorization: Bearer <token>。
    if (token && url.pathname !== '/api/health') {
      const header = req.headers.authorization;
      const given = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!tokenMatches(token, given)) throw new AppError(401, 'UNAUTHORIZED', '缺少或无效的访问令牌');
    }

    const method = req.method || 'GET';
    let matchedPath = false;
    for (const [routeMethod, pattern, handler] of routes) {
      const match = pattern.exec(url.pathname);
      if (!match) continue;
      matchedPath = true;
      if (routeMethod !== method) continue;
      const body = (method === 'POST' || method === 'PUT') ? await readJson(req) : undefined;
      const result = await handler({ req, res, url, body, params: match.slice(1) });
      if (!result) { if (!res.writableEnded) sendNoContent(res); return; }
      if (result.noContent) { sendNoContent(res); return; }
      if (result.download !== undefined) { sendDownloadJson(res, result.download, result.filename); return; }
      sendJson(res, result.status ?? 200, result.json);
      return;
    }
    if (matchedPath) throw new AppError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方法');
    throw notFound('NOT_FOUND', '接口不存在');
  }

  return server;
}
