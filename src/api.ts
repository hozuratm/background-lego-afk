import type {
  Api, Config, Display, Foreground, FortniteStatus, GameWindow, InputDevice,
  InputForeground, LiveEvent, Log, Notice, Resources, Rule,
} from './types';

export const endpoint = 'http://127.0.0.1:8765';

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let tokenPromise: Promise<string | null> | null = null;

/** Electron 下从主进程经受限 IPC 获取本次启动的访问令牌；浏览器模式返回 null。 */
export function authToken(): Promise<string | null> {
  if (!tokenPromise) {
    tokenPromise = Promise.resolve()
      .then(() => window.desktop?.getAuthToken?.() ?? null)
      .catch(() => null);
  }
  return tokenPromise;
}

async function request<T>(path: string, options: RequestInit = {}, format: 'json' | 'blob' = 'json'): Promise<T> {
  const timeout = AbortSignal.timeout(4500);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const token = await authToken();
  const headers: Record<string, string> = { 'X-Window-Console': '1' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(endpoint + path, {
      ...options, signal, cache: 'no-store', redirect: 'error', headers,
    });
  } catch {
    throw new Error(timeout.aborted ? '后端请求超时' : '后端服务未连接');
  }
  if (!response.ok) {
    const err = await response.json().catch(() => null);
    const message = typeof err?.message === 'string' ? err.message : `请求失败（${response.status}）`;
    throw new ApiError(message, response.status, typeof err?.code === 'string' ? err.code : undefined);
  }
  if (response.status === 204) return undefined as T;
  const content = format === 'blob' ? response.blob() : response.json();
  return content.catch(() => { throw new Error('后端返回的数据格式无效'); }) as Promise<T>;
}

const body = (method: string, value: unknown): RequestInit =>
  ({ method, body: JSON.stringify(value) });
const rulePath = (id: string) => '/api/rules/' + encodeURIComponent(id);
const noticesPath = '/api/notifications/history';

export const httpApi: Api = {
  async snapshot(signal) {
    const get = <T,>(path: string) => request<T>(path, { signal });
    const [status, window, foreground, system, game, displays, devices, input, notices] = await Promise.all([
      get<FortniteStatus>('/api/fortnite/status'),
      get<GameWindow | null>('/api/fortnite/window'),
      get<Foreground | null>('/api/foreground-window'),
      get<Resources>('/api/system/resources'),
      get<Resources | null>('/api/fortnite/resources'),
      get<Display[]>('/api/system/displays'),
      get<InputDevice[]>('/api/input/devices'),
      get<InputForeground>('/api/input/foreground'),
      get<Notice[]>(noticesPath + '?limit=1'),
    ]);
    return { status, window, foreground, system, game, displays, devices, input, latest: notices[0] ?? null };
  },
  layout: value => request('/api/window/layout', body('POST', value)),
  minimize: () => request('/api/window/minimize', body('POST', {})),
  restore: () => request('/api/window/restore', body('POST', {})),
  topmost: enabled => request('/api/window/topmost', body('POST', { enabled })),
  rules: () => request<Rule[]>('/api/rules'),
  addRule: rule => request('/api/rules', body('POST', rule)),
  updateRule: ({ id, ...rule }) => request(rulePath(id), body('PUT', rule)),
  deleteRule: id => request(rulePath(id), { method: 'DELETE' }),
  notices: () => request(noticesPath + '?limit=100'),
  config: () => request<Config>('/api/config'),
  saveConfig: config => request('/api/config', body('PUT', config)),
  logs: level => request<Log[]>(`/api/logs?limit=200&level=${level}`),
  exportLogs: level => request('/api/logs/export', body('POST', { level: level || null }), 'blob'),
  clearLogs: () => request('/api/logs', { method: 'DELETE' }),
  automation: signal => request('/api/input/automation', { signal }),
  startAutomation: profile => request('/api/input/automation/start', body('POST', profile)),
  stopAutomation: runId => request('/api/input/automation/stop', body('POST', { runId })),
};

const eventTypes = ['process_exit', 'window_hung', 'window_blur', 'cpu_high',
  'memory_high', 'gpu_high', 'controller_disconnect', 'notification', 'automation_changed'];

export function subscribeLive(onEvent: (event: LiveEvent) => void, onStatus: (open: boolean) => void) {
  let socket: WebSocket;
  let retry: ReturnType<typeof setTimeout>;
  let stopped = false;
  let delay = 1000;
  const seen = new Set<string>();

  async function connect() {
    const token = await authToken();
    if (stopped) return;
    const url = endpoint.replace('http:', 'ws:') + '/api/events' + (token ? '?token=' + encodeURIComponent(token) : '');
    try {
      socket = new WebSocket(url);
    } catch {
      onStatus(false);
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 15000);
      return;
    }
    socket.onopen = () => {
      delay = 1000;
      onStatus(true);
    };
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      let event: LiveEvent;
      try { event = JSON.parse(data); } catch { return; }
      if (event?.version !== 1 || typeof event.id !== 'string' || typeof event.at !== 'string' ||
          !eventTypes.includes(event.type) || seen.has(event.id)) return;
      if (seen.size >= 256) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      seen.add(event.id);
      onEvent(event);
    };
    socket.onclose = () => {
      if (stopped) return;
      onStatus(false);
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 15000);
    };
  }

  void connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    }
  };
}

