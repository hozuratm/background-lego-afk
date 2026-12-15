import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';
import smoke from './smoke.cjs';

const browser = process.env.CONSOLE_SMOKE_BROWSER ??
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const profile = await mkdtemp(join(tmpdir(), 'console-browser-smoke-'));
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
const address = server.httpServer.address();
const child = spawn(browser, [
  '--headless=new', '--no-first-run', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'http://127.0.0.1:' + address.port,
], { stdio: 'ignore', windowsHide: true });
let launchError;
child.once('error', error => { launchError = error; });
let socket;

try {
  let endpoint;
  for (let attempt = 0; attempt < 60 && !endpoint; attempt++) {
    if (launchError) throw launchError;
    try {
      const port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
      const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
      endpoint = targets.find(item => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'))?.webSocketDebuggerUrl;
    } catch {}
    if (!endpoint) await new Promise(resolve => setTimeout(resolve, 150));
  }
  if (!endpoint) throw new Error('无法连接测试浏览器');
  socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let count = 0;
  const executeJavaScript = expression => new Promise((resolve, reject) => {
    const id = ++count;
    const timer = setTimeout(() => {
      socket.removeEventListener('message', receive);
      reject(new Error('浏览器执行超时'));
    }, 3000);
    function receive(event) {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      clearTimeout(timer);
      socket.removeEventListener('message', receive);
      const error = message.error?.message ?? message.result?.exceptionDetails?.exception?.description;
      if (error) reject(new Error(error));
      else resolve(message.result?.result.value);
    }
    socket.addEventListener('message', receive);
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
  await smoke({ executeJavaScript }, false);
  console.log('浏览器界面冒烟测试通过');
} finally {
  socket?.close();
  child.kill();
  await new Promise(resolve => server.httpServer.close(resolve));
}

