import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Dashboard } from './Dashboard';
import { Layouts } from './Layouts';
import { Rules } from './Rules';
import { Input } from './Input';
import { Settings } from './Settings';
import { Action, Status } from './ui';
import { useConsole } from './useConsole';
import './style.css';

const pages = {
  dashboard: { label: '总览', title: '监控总览', icon: '▦', component: Dashboard },
  layouts: { label: '窗口布局', title: '窗口布局', icon: '▣', component: Layouts },
  rules: { label: '监控提醒', title: '监控提醒', icon: '◈', component: Rules },
  input: { label: '输入设备', title: '输入设备与自动挂机', icon: '◇', component: Input },
  settings: { label: '设置与日志', title: '设置与日志', icon: '≡', component: Settings },
};
type Page = keyof typeof pages;
function getPage(): Page {
  const key = location.hash.slice(2);
  return Object.hasOwn(pages, key) ? key as Page : 'dashboard';
}

function App() {
  const app = useConsole();
  const [page, setPage] = useState<Page>(getPage);
  const { title, component: PageComponent } = pages[page];
  const backendState = app.backend?.state;
  const backendStarting = !app.demo && (backendState === 'starting' || (backendState === undefined && !!window.desktop && !app.connected));
  const backendFailed = !app.demo && backendState === 'failed';
  const topStatus = app.demo ? '演示模式'
    : app.connected ? '后端已连接'
    : backendFailed ? '后端启动失败'
    : backendStarting ? '后端正在启动…'
    : app.authError ? '后端鉴权失败'
    : '后端服务未连接';
  const topTone = app.demo ? 'warn' : app.connected ? 'ok' : backendFailed ? 'bad' : backendStarting ? 'warn' : app.authError ? 'bad' : 'muted';
  useEffect(() => {
    const update = () => setPage(getPage());
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  useEffect(() => { document.title = title + ' · 游戏窗口控制台'; }, [title]);

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-icon" aria-hidden="true">▣</span>
        <div><b>游戏控制台</b><small>单 PC 工作台</small></div></div>
      <nav aria-label="主导航">{Object.entries(pages).map(([key, item]) => <a key={key} href={'#/' + key}
        aria-current={key === page ? 'page' : undefined}><span aria-hidden="true">{item.icon}</span>{item.label}</a>)}</nav>
      <div className="sidebar-footer"><span>监控目标</span><b>堡垒之夜</b></div>
    </aside>
    <main>
      <div className="topbar">
        <Status tone={topTone}>{topStatus}</Status>
        <div className="actions">
          {app.automation?.runId && <Action console={app} name="global-stop" variant="danger" onClick={() => {
            const runId = app.automation?.runId;
            if (runId) void app.run('global-stop', async () => app.publishAutomation(await app.api.stopAutomation(runId)), '自动挂机已停止');
          }}>停止自动输入</Action>}
          <button type="button" onClick={app.toggleDemo} disabled={!!app.pending || !!app.automation?.runId}>{app.demo ? '退出演示' : '打开演示'}</button>
        </div>
      </div>
      <div className="page" key={String(app.demo) + page}>
        <div className="page-header"><h1>{title}</h1>{app.lastSync && <span>最近采样 {app.lastSync}</span>}</div>
        {app.demo && <p className="banner">演示数据仅用于界面联调。窗口操作和自动输入均使用模拟状态。</p>}
        {backendStarting && <p className="banner" role="status">后端服务正在启动，请稍候…</p>}
        {backendFailed && <p className="banner" role="alert">后端启动失败：{app.backend?.reason || '未知原因'}</p>}
        {!app.demo && app.authError && <p className="banner" role="alert">后端鉴权失败：{app.authError}</p>}
        <PageComponent console={app} />
      </div>
    </main>
    {app.feedback && <div className={'toast ' + (app.feedback.bad ? 'bad' : 'ok')}
      role={app.feedback.bad ? 'alert' : 'status'}>{app.feedback.message}</div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);

