'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function get(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({
      host: '127.0.0.1', port: 8765, path, timeout: 3000,
      headers: { 'X-Window-Console': '1', ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

/** 启动真实后端后的 Electron 冒烟测试：主进程托管、健康校验、令牌鉴权、渲染层连接。 */
module.exports = async function backendSmoke({ window, token, status }) {
  const until = async (predicate, label, timeoutMs = 20000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await sleep(100);
    }
    assert.fail(label);
  };
  const evaluate = source => window.webContents.executeJavaScript(source);

  await until(() => ['ready', 'failed'].includes(status().state), '后端未进入 ready 或 failed 状态');
  assert.equal(status().state, 'ready', `后端启动失败：${status().reason || '未知原因'}`);

  // 主进程健康校验与 HTTP 鉴权
  const health = await get('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json?.service, 'game-window-console-backend');
  assert.equal((await get('/api/rules')).status, 401, '无令牌应返回 401');
  assert.equal((await get('/api/rules', { Authorization: 'Bearer wrong-token' })).status, 401, '错误令牌应返回 401');
  assert.equal((await get('/api/rules', { Authorization: `Bearer ${token}` })).status, 200, '正确令牌应返回 200');
  assert.equal((await get('/api/rules', { Origin: 'http://evil.example', Authorization: `Bearer ${token}` })).status, 403, '非法 Origin 应返回 403');
  assert.equal((await get('/api/rules', { Authorization: `Bearer ${token}`, Host: 'evil.example' })).status, 403, '非法 Host 应返回 403');

  // 渲染层：经 preload 获取令牌，页面显示后端已连接
  assert.equal(await evaluate("typeof window.desktop?.getAuthToken"), 'function');
  assert.equal(await evaluate("typeof window.require"), 'undefined', '渲染层不应暴露 Node');
  assert.equal(await evaluate("window.desktop.getAuthToken()"), token, '渲染层应能通过受限 IPC 获取本次启动的令牌');
  await until(() => evaluate("document.body.innerText.includes('后端已连接')"), '页面未显示“后端已连接”（HTTP 带令牌请求失败）');

  // WebSocket 带令牌连接
  await evaluate("location.hash = '#/settings'");
  await until(() => evaluate("document.body.innerText.includes('WebSocket 已连接')"), '页面未显示“WebSocket 已连接”');

  // 日志与页面文本不得包含完整令牌
  const logs = await get('/api/logs?limit=200', { Authorization: `Bearer ${token}` });
  assert.equal(logs.status, 200);
  assert.ok(!logs.text.includes(token), '后端日志中出现了完整令牌');
  const bodyText = await evaluate('document.body.innerText');
  assert.ok(!bodyText.includes(token), '页面文本中出现了完整令牌');

};
