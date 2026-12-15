import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import WebSocket from 'ws';
import { startServer } from '../server.mjs';
import { MockPlatform } from './helpers/mock-platform.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function boot(t, platformOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwc-api-'));
  const clock = {
    t: Date.parse('2026-12-15T06:00:00.000Z'),
    now() { return new Date(this.t); },
    advance(ms) { this.t += ms; },
  };
  const platform = new MockPlatform({ clock, ...platformOptions });
  const instance = await startServer({
    platform, dataDir: dir, port: 0, host: '127.0.0.1', autoTick: false,
    now: () => clock.now(), loggerOptions: { console: false },
  });
  const h = {
    dir, clock, platform, instance, backend: instance.backend, port: instance.port,
    base: `http://127.0.0.1:${instance.port}`,
    async step(ms = 0) { clock.advance(ms); await instance.backend.tick(); },
    async req(method, urlPath, opts = {}) {
      const headers = { 'X-Window-Console': '1', ...(opts.headers || {}) };
      let body;
      if (opts.body !== undefined) {
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        body = JSON.stringify(opts.body);
      } else if (opts.rawBody !== undefined) {
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        body = opts.rawBody;
      }
      const res = await fetch(h.base + urlPath, { method, headers, body });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
      return { status: res.status, json, text, headers: res.headers };
    },
  };
  t.after(async () => {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return h;
}

test('HTTP 安全：标记头、Origin 白名单、CORS 预检、Host 校验与错误格式', async t => {
  const h = await boot(t);
  // 缺少标记头
  let res = await fetch(h.base + '/api/rules');
  assert.equal(res.status, 403);
  let json = await res.json();
  assert.equal(json.code, 'FORBIDDEN');
  assert.ok(json.message.length > 0);

  // 不允许的 Origin
  res = await fetch(h.base + '/api/rules', { headers: { 'X-Window-Console': '1', Origin: 'http://evil.example' } });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'FORBIDDEN_ORIGIN');

  // 允许的 Electron 来源
  res = await fetch(h.base + '/api/rules', { headers: { 'X-Window-Console': '1', Origin: 'game-console://app' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), 'game-console://app');
  assert.match(res.headers.get('vary') || '', /Origin/i);

  // 允许的开发来源
  res = await fetch(h.base + '/api/rules', { headers: { 'X-Window-Console': '1', Origin: 'http://127.0.0.1:5173' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');

  // 预检
  res = await fetch(h.base + '/api/rules', {
    method: 'OPTIONS',
    headers: {
      Origin: 'game-console://app',
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'x-window-console, content-type',
    },
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), 'game-console://app');
  assert.match(res.headers.get('access-control-allow-methods'), /PUT/);
  assert.match(res.headers.get('access-control-allow-headers'), /X-Window-Console/);
  assert.match(res.headers.get('access-control-allow-headers'), /Content-Type/);

  // 非 loopback Host（DNS 重绑定防护）
  const hostStatus = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: h.port, path: '/api/rules', method: 'GET',
      headers: { Host: 'evil.example', 'X-Window-Console': '1' },
    }, response => { response.resume(); resolve(response.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(hostStatus, 403);

  // 404 / 405 / 非法 JSON / 超大体
  assert.equal((await h.req('GET', '/api/unknown')).status, 404);
  assert.equal((await h.req('GET', '/api/unknown')).json.code, 'NOT_FOUND');
  const wrongMethod = await h.req('PATCH', '/api/rules');
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.json.code, 'METHOD_NOT_ALLOWED');
  const badJson = await h.req('POST', '/api/rules', { rawBody: '{bad json' });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.json.code, 'INVALID_JSON');
  const tooLarge = await h.req('POST', '/api/rules', { rawBody: JSON.stringify({ padding: 'x'.repeat(1024 * 1024 + 10) }) });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.json.code, 'PAYLOAD_TOO_LARGE');
});

test('HTTP 进程与窗口接口：未运行状态、启动识别、布局/最小化/恢复/置顶', async t => {
  const h = await boot(t);
  // 游戏未启动：返回明确状态而非 500
  let res = await h.req('GET', '/api/fortnite/status');
  assert.deepEqual(res.json, { running: false, startedAt: null });
  assert.equal((await h.req('GET', '/api/fortnite/window')).json, null);
  assert.equal((await h.req('GET', '/api/fortnite/resources')).json, null);
  const fg0 = await h.req('GET', '/api/foreground-window');
  assert.equal(fg0.json.isFortnite, false);
  assert.deepEqual((await h.req('GET', '/api/input/foreground')).json, { possibleConflict: null, message: '未检测到堡垒之夜窗口' });
  const auto0 = await h.req('GET', '/api/input/automation');
  assert.equal(auto0.json.supported, false);
  assert.equal(auto0.json.state, 'idle');
  const displays = await h.req('GET', '/api/system/displays');
  assert.equal(displays.json.length, 2);
  assert.deepEqual(displays.json[0], { id: 'mon-a', name: '显示器 1', primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } });
  const devices = await h.req('GET', '/api/input/devices');
  assert.deepEqual(devices.json.map(d => d.kind), ['keyboard', 'mouse', 'controller']);
  assert.equal(devices.json[2].batteryPercent, 80);

  const layoutBody = { displayId: 'mon-a', rect: { x: 0, y: 0, width: 640, height: 360 }, activate: false };
  assert.equal((await h.req('POST', '/api/window/layout', { body: layoutBody })).status, 404);
  assert.equal((await h.req('POST', '/api/window/minimize', { body: {} })).json.code, 'TARGET_NOT_FOUND');
  assert.equal((await h.req('POST', '/api/window/restore', { body: {} })).status, 404);
  assert.equal((await h.req('POST', '/api/window/topmost', { body: { enabled: true } })).status, 404);

  // 游戏启动后自动识别
  h.platform.startGame({ startedAt: new Date('2026-12-15T05:50:00.000Z') });
  await h.step(0);
  const status = await h.req('GET', '/api/fortnite/status');
  assert.deepEqual(status.json, { running: true, startedAt: '2026-12-15T05:50:00.000Z' });
  const win = await h.req('GET', '/api/fortnite/window');
  assert.deepEqual(win.json, {
    displayId: 'mon-a', rect: { x: 100, y: 100, width: 800, height: 600 },
    minimized: false, focused: true, responsive: true, topmost: false,
  });
  assert.equal((await h.req('GET', '/api/foreground-window')).json.isFortnite, true);
  assert.equal((await h.req('GET', '/api/input/foreground')).json.possibleConflict, false);
  const gameRes = await h.req('GET', '/api/fortnite/resources');
  assert.deepEqual(gameRes.json, { cpuPercent: 5, memoryMiB: 3000, gpuPercent: 10 });
  const sysRes = await h.req('GET', '/api/system/resources');
  assert.deepEqual(sysRes.json, { cpuPercent: 10, memoryMiB: 8000, gpuPercent: 20 });

  // 前台切换到其他游戏
  h.platform.focusOther('其他游戏');
  await h.step(0);
  // 隐私：非游戏窗口默认只暴露进程名，不暴露标题
  assert.deepEqual((await h.req('GET', '/api/foreground-window')).json, { title: 'other-game.exe', isFortnite: false });
  const conflict = await h.req('GET', '/api/input/foreground');
  assert.equal(conflict.json.possibleConflict, true);
  assert.match(conflict.json.message, /other-game\.exe/);
  assert.match(conflict.json.message, /手柄/);
  const winUnfocused = await h.req('GET', '/api/fortnite/window');
  assert.equal(winUnfocused.json.focused, false);

  // 应用布局：不激活时保留前台窗口
  res = await h.req('POST', '/api/window/layout', {
    body: { displayId: 'mon-b', rect: { x: 2000, y: 100, width: 1280, height: 720 }, activate: false },
  });
  assert.equal(res.status, 204);
  assert.equal(res.text, '');
  assert.equal(h.platform.calls.at(-1).method, 'layoutWindow');
  assert.equal(h.platform.calls.at(-1).activate, false);
  const fgAfter = await h.req('GET', '/api/foreground-window');
  assert.equal(fgAfter.json.title, 'other-game.exe');
  let winAfter = await h.req('GET', '/api/fortnite/window');
  assert.deepEqual(winAfter.json, {
    displayId: 'mon-b', rect: { x: 2000, y: 100, width: 1280, height: 720 },
    minimized: false, focused: false, responsive: true, topmost: false,
  });

  // 请求激活被拒绝时返回明确错误
  h.platform.denyActivate = true;
  res = await h.req('POST', '/api/window/layout', {
    body: { displayId: 'mon-a', rect: { x: 0, y: 0, width: 1920, height: 1040 }, activate: true },
  });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'ACTIVATE_FAILED');
  assert.match(res.json.message, /拒绝/);
  h.platform.denyActivate = false;
  winAfter = await h.req('GET', '/api/fortnite/window');
  assert.equal(winAfter.json.displayId, 'mon-a');
  assert.equal(winAfter.json.focused, false);

  // 激活成功
  res = await h.req('POST', '/api/window/layout', {
    body: { displayId: 'mon-a', rect: { x: 0, y: 0, width: 1280, height: 720 }, activate: true },
  });
  assert.equal(res.status, 204);
  winAfter = await h.req('GET', '/api/fortnite/window');
  assert.equal(winAfter.json.focused, true);
  assert.equal((await h.req('GET', '/api/foreground-window')).json.isFortnite, true);

  // 最小化状态下应用布局会先恢复
  await h.platform.minimizeWindow(winAfter.json ? h.platform.window.hwnd : 0);
  await h.step(0);
  res = await h.req('POST', '/api/window/layout', {
    body: { displayId: 'mon-a', rect: { x: 1240, y: 640, width: 640, height: 360 }, activate: false },
  });
  assert.equal(res.status, 204);
  winAfter = await h.req('GET', '/api/fortnite/window');
  assert.equal(winAfter.json.minimized, false);
  assert.deepEqual(winAfter.json.rect, { x: 1240, y: 640, width: 640, height: 360 });

  // 布局校验错误
  const cases = [
    [{ displayId: 'missing', rect: { x: 0, y: 0, width: 100, height: 100 }, activate: false }, 400, 'DISPLAY_NOT_FOUND'],
    [{ displayId: 'mon-a', rect: { x: 5000, y: 0, width: 100, height: 100 }, activate: false }, 400, 'INVALID_LAYOUT'],
    [{ displayId: 'mon-a', rect: { x: 2000, y: 0, width: 100, height: 100 }, activate: false }, 400, 'INVALID_LAYOUT'],
    [{ displayId: 'mon-a', rect: { x: 0, y: 0, width: 0, height: 100 }, activate: false }, 400, 'INVALID_LAYOUT'],
    [{ displayId: 'mon-a', rect: { x: 0.5, y: 0, width: 100, height: 100 }, activate: false }, 400, 'INVALID_LAYOUT'],
    [{ displayId: 'mon-a', rect: { x: 0, y: 0, width: 100, height: 100 }, activate: 'yes' }, 400, 'INVALID_LAYOUT'],
    [{ displayId: 'mon-a', rect: { x: 0, y: 0, width: 100, height: 100 } }, 400, 'INVALID_LAYOUT'],
    [{}, 400, 'INVALID_LAYOUT'],
  ];
  for (const [body, status, code] of cases) {
    const r = await h.req('POST', '/api/window/layout', { body });
    assert.equal(r.status, status, JSON.stringify(body));
    assert.equal(r.json.code, code, JSON.stringify(body));
    assert.ok(typeof r.json.message === 'string' && r.json.message.length > 0);
  }

  // 置顶
  assert.equal((await h.req('POST', '/api/window/topmost', { body: { enabled: true } })).status, 204);
  assert.equal((await h.req('GET', '/api/fortnite/window')).json.topmost, true);
  assert.equal((await h.req('POST', '/api/window/topmost', { body: { enabled: false } })).status, 204);
  assert.equal((await h.req('GET', '/api/fortnite/window')).json.topmost, false);
  const badTop = await h.req('POST', '/api/window/topmost', { body: { enabled: 'yes' } });
  assert.equal(badTop.status, 400);
  assert.equal(badTop.json.code, 'INVALID_PARAM');

  // 最小化 / 恢复
  assert.equal((await h.req('POST', '/api/window/minimize', { body: {} })).status, 204);
  let w = await h.req('GET', '/api/fortnite/window');
  assert.equal(w.json.minimized, true);
  assert.equal(w.json.focused, false);
  assert.equal((await h.req('GET', '/api/foreground-window')).json.isFortnite, false);
  h.platform.focusGame(); // 恢复前模型允许焦点回到其他窗口或游戏；最小化下由平台层处理
  assert.equal((await h.req('POST', '/api/window/restore', { body: {} })).status, 204);
  w = await h.req('GET', '/api/window/minimize', {});
  assert.equal(w.status, 405);
  w = await h.req('GET', '/api/fortnite/window');
  assert.equal(w.json.minimized, false);
  // 未最小化时恢复是幂等的
  assert.equal((await h.req('POST', '/api/window/restore', { body: {} })).status, 204);

  // 进程退出后窗口消失
  h.platform.exitGame();
  await h.step(0);
  assert.equal((await h.req('GET', '/api/fortnite/status')).json.running, false);
  assert.equal((await h.req('GET', '/api/fortnite/window')).json, null);
  assert.equal((await h.req('POST', '/api/window/minimize', { body: {} })).status, 404);
});

test('HTTP 规则与配置接口：CRUD、校验、导入导出与持久化', async t => {
  const h = await boot(t);
  let res = await h.req('GET', '/api/rules');
  assert.equal(res.status, 200);
  assert.equal(res.json.length, 2);
  assert.deepEqual(Object.keys(res.json[0]).sort(), ['cooldownMs', 'enabled', 'id', 'intervalMs', 'kind', 'lastTriggeredAt', 'threshold']);

  res = await h.req('POST', '/api/rules', { body: { kind: 'cpu_high', enabled: true, threshold: 60, intervalMs: 1000 } });
  assert.equal(res.status, 200);
  const created = res.json;
  assert.match(created.id, /^r-/);
  assert.equal(created.kind, 'cpu_high');

  res = await h.req('PUT', `/api/rules/${encodeURIComponent(created.id)}`, {
    body: { kind: 'memory_high', enabled: false, threshold: 4096, intervalMs: 2000 },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { id: created.id, kind: 'memory_high', enabled: false, threshold: 4096, intervalMs: 2000, cooldownMs: 60000, lastTriggeredAt: null });
  assert.equal((await h.req('GET', '/api/rules')).json.find(r => r.id === created.id).kind, 'memory_high');

  assert.equal((await h.req('PUT', '/api/rules/missing-id', { body: { kind: 'process_exit', enabled: true, threshold: null, intervalMs: 500 } })).status, 404);
  res = await h.req('POST', '/api/rules', { body: { kind: 'cpu_high', enabled: true, threshold: 120, intervalMs: 1000 } });
  assert.equal(res.status, 400);
  assert.equal(res.json.code, 'INVALID_RULE');
  res = await h.req('POST', '/api/rules', { body: { kind: 'process_exit', enabled: true, threshold: 5, intervalMs: 1000 } });
  assert.equal(res.status, 400);

  const persistedRules = JSON.parse(fs.readFileSync(path.join(h.dir, 'rules.json'), 'utf8'));
  assert.ok(persistedRules.some(r => r.id === created.id));

  res = await h.req('DELETE', `/api/rules/${encodeURIComponent(created.id)}`);
  assert.equal(res.status, 204);
  assert.equal((await h.req('DELETE', `/api/rules/${encodeURIComponent(created.id)}`)).status, 404);
  assert.equal((await h.req('GET', '/api/rules')).json.length, 2);

  // 配置
  res = await h.req('GET', '/api/config');
  assert.deepEqual(res.json, { version: 1, refreshMs: 1500, sound: false, windowsNotifications: false, logLevel: 'info', presets: [] });
  const nextConfig = {
    version: 1, refreshMs: 2500, sound: true, windowsNotifications: true, logLevel: 'debug',
    presets: [{ id: 'p1', name: '单屏小窗', displayId: 'mon-a', rect: { x: 1280, y: 680, width: 640, height: 360 }, activate: false }],
  };
  res = await h.req('PUT', '/api/config', { body: nextConfig });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, nextConfig);
  assert.deepEqual((await h.req('GET', '/api/config')).json, nextConfig);
  const persistedConfig = JSON.parse(fs.readFileSync(path.join(h.dir, 'config.json'), 'utf8'));
  assert.deepEqual(persistedConfig, nextConfig);

  res = await h.req('PUT', '/api/config', { body: { ...nextConfig, refreshMs: 100 } });
  assert.equal(res.status, 400);
  assert.equal(res.json.code, 'INVALID_CONFIG');
  assert.match(res.json.message, /配置格式无效/);
  assert.deepEqual((await h.req('GET', '/api/config')).json, nextConfig, '无效配置不应覆盖已保存配置');

  res = await h.req('POST', '/api/config/import', { body: { ...nextConfig, refreshMs: 1800, presets: [] } });
  assert.equal(res.status, 200);
  assert.equal(res.json.refreshMs, 1800);
  res = await h.req('POST', '/api/config/export', { body: {} });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /window-console-config\.json/);
  assert.equal(res.json.refreshMs, 1800);
});

test('HTTP 通知、日志与导出接口', async t => {
  const h = await boot(t);
  h.platform.startGame();
  await h.step(0);

  let res = await h.req('POST', '/api/notifications/test', { body: {} });
  assert.equal(res.status, 200);
  const notice = res.json;
  assert.equal(notice.kind, 'window_blur');
  assert.equal(notice.severity, 'warn');
  assert.ok(Date.parse(notice.at));
  assert.equal(h.platform.notifications.length, 0, '未启用系统通知时不应调用平台通知');

  await h.req('PUT', '/api/config', { body: { ...h.backend.getConfig(), sound: true, windowsNotifications: true } });
  await h.req('POST', '/api/notifications/test', { body: {} });
  await sleep(15);
  assert.equal(h.platform.notifications.length, 1);
  assert.equal(h.platform.sounds, 1);

  res = await h.req('GET', '/api/notifications/history?limit=1');
  assert.equal(res.json.length, 1);
  assert.equal(res.json[0].message, '测试提醒：通知通道工作正常');
  res = await h.req('GET', '/api/notifications/history?limit=100');
  assert.equal(res.json.length, 2);
  assert.ok(Date.parse(res.json[0].at) >= Date.parse(res.json[1].at));
  assert.equal((await h.req('GET', '/api/notifications/history?limit=0')).status, 400);
  assert.equal((await h.req('GET', '/api/notifications/history?limit=101')).status, 400);
  assert.equal((await h.req('GET', '/api/notifications/history?limit=abc')).status, 400);

  // 日志：倒序、级别过滤、导出、清空
  res = await h.req('GET', '/api/logs?limit=200&level=');
  assert.equal(res.status, 200);
  assert.ok(res.json.length >= 3);
  assert.ok(res.json.every(l => typeof l.id === 'string' && typeof l.at === 'string' && l.message));
  for (let i = 1; i < res.json.length; i += 1) assert.ok(Date.parse(res.json[i - 1].at) >= Date.parse(res.json[i].at));
  const allLogs = res.json;
  assert.ok(allLogs.some(l => l.level === 'warn' && l.message.includes('测试提醒：通知通道工作正常')));

  res = await h.req('GET', '/api/logs?limit=200&level=warn');
  assert.ok(res.json.length >= 1 && res.json.every(l => l.level === 'warn'));
  assert.equal((await h.req('GET', '/api/logs?level=verbose')).status, 400);
  assert.equal((await h.req('GET', '/api/logs?level=verbose')).json.code, 'INVALID_LEVEL');
  assert.equal((await h.req('GET', '/api/logs?limit=0')).status, 400);

  res = await h.req('POST', '/api/logs/export', { body: { level: null } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /window-console-logs\.json/);
  assert.ok(Array.isArray(res.json) && res.json.length >= allLogs.length);
  res = await h.req('POST', '/api/logs/export', { body: { level: 'warn' } });
  assert.ok(res.json.every(l => l.level === 'warn'));
  assert.equal((await h.req('POST', '/api/logs/export', { body: { level: 'bad' } })).status, 400);

  res = await h.req('DELETE', '/api/logs');
  assert.equal(res.status, 204);
  assert.deepEqual((await h.req('GET', '/api/logs?limit=200&level=')).json, []);
  h.backend.logger.flush();
  assert.ok(fs.readdirSync(path.join(h.dir, 'logs')).some(name => name.startsWith('backend-')));
});

test('HTTP 自动挂机接口：启动、冲突、停止、幂等与校验', async t => {
  const h = await boot(t);
  h.platform.startGame();
  await h.step(0);
  let res = await h.req('GET', '/api/input/automation');
  assert.deepEqual(res.json, { supported: true, state: 'idle', runId: null, message: null, endsAt: null });

  const profile = { input: { kind: 'keyboard', code: 'KeyW' }, holdMs: 60, intervalMs: 100, durationSeconds: 5 };
  res = await h.req('POST', '/api/input/automation/start', { body: profile });
  assert.equal(res.status, 200);
  const started = res.json;
  assert.equal(started.supported, true);
  assert.equal(started.state, 'running');
  assert.match(started.runId, /^run-/);
  assert.ok(started.endsAt);
  assert.equal(h.platform.actions[0].type, 'keyDown');
  assert.equal(h.platform.actions[0].code, 'KeyW');

  res = await h.req('POST', '/api/input/automation/start', { body: profile });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'AUTOMATION_RUNNING');

  await sleep(120);
  assert.ok(h.platform.actions.some(a => a.type === 'keyUp' && a.code === 'KeyW'));
  assert.equal((await h.req('GET', '/api/input/automation')).json.state, 'running');

  res = await h.req('POST', '/api/input/automation/stop', { body: { runId: 'run-wrong' } });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'RUN_MISMATCH');
  assert.equal((await h.req('GET', '/api/input/automation')).json.state, 'running');

  res = await h.req('POST', '/api/input/automation/stop', { body: { runId: started.runId } });
  assert.equal(res.status, 200);
  assert.equal(res.json.state, 'idle');
  assert.equal(res.json.runId, null);
  assert.equal(res.json.endsAt, null);
  assert.equal(res.json.message, '已停止');
  assert.equal(h.platform.actions.at(-1).type, 'keyUp');
  const count = h.platform.actions.length;
  await sleep(160);
  assert.equal(h.platform.actions.length, count);

  res = await h.req('POST', '/api/input/automation/stop', { body: { runId: started.runId } });
  assert.equal(res.status, 200);
  assert.equal(res.json.state, 'idle');

  res = await h.req('POST', '/api/input/automation/start', { body: { ...profile, holdMs: 10 } });
  assert.equal(res.status, 400);
  assert.equal(res.json.code, 'INVALID_AUTOMATION');
  res = await h.req('POST', '/api/input/automation/start', {
    body: { input: { kind: 'stick', side: 'left', x: 0.4, y: 0 }, holdMs: 50, intervalMs: 100, durationSeconds: 5 },
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.code, 'UNSUPPORTED_INPUT');
  assert.match(res.json.message, /不支持/);
  res = await h.req('POST', '/api/input/automation/stop', { body: {} });
  assert.equal(res.status, 400);
  assert.equal(res.json.code, 'INVALID_RUN_ID');
});

test('WebSocket：Origin 校验、自动化事件与规则提醒事件推送', async t => {
  const h = await boot(t);
  const url = `ws://127.0.0.1:${h.port}/api/events`;

  // 不允许的来源拒绝握手
  const status = await new Promise(resolve => {
    const ws = new WebSocket(url, { origin: 'http://evil.example' });
    ws.on('unexpected-response', (req, res) => { resolve(res.statusCode); res.resume(); });
    ws.on('open', () => { ws.close(); resolve(101); });
    ws.on('error', () => resolve('error'));
  });
  assert.equal(status, 403);

  const received = [];
  const ws = new WebSocket(url, { origin: 'game-console://app' });
  await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
  ws.on('message', data => {
    try { received.push(JSON.parse(data.toString())); } catch { /* ignore */ }
  });
  t.after(() => { try { ws.terminate(); } catch { /* ignore */ } });

  // 自动化事件
  h.platform.startGame();
  await h.step(0);
  const started = (await h.req('POST', '/api/input/automation/start', {
    body: { input: { kind: 'keyboard', code: 'Space' }, holdMs: 50, intervalMs: 100, durationSeconds: 5 },
  })).json;
  await h.req('POST', '/api/input/automation/stop', { body: { runId: started.runId } });

  // 规则提醒事件
  await h.req('DELETE', '/api/rules/rule-process-exit');
  await h.req('POST', '/api/rules', { body: { kind: 'process_exit', enabled: true, threshold: null, intervalMs: 500 } });
  await h.step(500); // 建立基线
  h.platform.exitGame();
  await h.step(600);
  await sleep(60);

  const automationEvents = received.filter(e => e.type === 'automation_changed');
  assert.ok(automationEvents.length >= 2, `应收到 automation_changed，实际 ${received.map(e => e.type).join(',')}`);
  const exitEvents = received.filter(e => e.type === 'process_exit');
  assert.equal(exitEvents.length, 1);
  const notice = exitEvents[0].notice;
  assert.equal(notice.kind, 'process_exit');
  assert.match(notice.message, /进程已退出/);
  assert.equal(received.filter(e => e.type === 'notification').length, 1);
  for (const ev of received) {
    assert.equal(ev.version, 1);
    assert.equal(typeof ev.id, 'string');
    assert.equal(typeof ev.at, 'string');
    assert.ok(!Number.isNaN(Date.parse(ev.at)));
    assert.ok(['process_exit', 'window_blur', 'window_hung', 'cpu_high', 'memory_high', 'gpu_high',
      'controller_disconnect', 'notification', 'automation_changed', 'monitor_changed',
      'fortnite.process_started', 'fortnite.process_exited', 'fortnite.window_found', 'fortnite.window_lost',
      'window.focus_changed', 'input.device_connected', 'input.device_disconnected',
      'resource.threshold_exceeded'].includes(ev.type));
  }
  const history = (await h.req('GET', '/api/notifications/history?limit=100')).json;
  assert.equal(history[0].id, notice.id);
});
