import { useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Dashboard } from './Dashboard';
import { Layouts } from './Layouts';
import { Rules } from './Rules';
import { Input } from './Input';
import { Settings } from './Settings';
import { Action } from './ui';
import appIcon from './assets/app-icon.png';
import { useConsole } from './useConsole';
import './style.css';

const iconProps = {
  viewBox: '0 0 20 20', width: 18, height: 18, fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
} as const;
const icons: Record<'dashboard' | 'layouts' | 'rules' | 'input' | 'settings', ReactNode> = {
  dashboard: <svg {...iconProps}><rect x="2.5" y="2.5" width="6" height="6" rx="1.3" /><rect x="11.5" y="2.5" width="6" height="6" rx="1.3" /><rect x="2.5" y="11.5" width="6" height="6" rx="1.3" /><rect x="11.5" y="11.5" width="6" height="6" rx="1.3" /></svg>,
  layouts: <svg {...iconProps}><rect x="2.5" y="3.5" width="15" height="13" rx="2" /><path d="M2.5 7.5h15M8 7.5v9" /></svg>,
  rules: <svg {...iconProps}><path d="M10 3a4.6 4.6 0 0 0-4.6 4.6v3.1L4 13.5h12l-1.4-2.8V7.6A4.6 4.6 0 0 0 10 3Z" /><path d="M8.1 16a2.1 2.1 0 0 0 3.8 0" /></svg>,
  input: <svg {...iconProps}><rect x="2" y="5" width="16" height="10" rx="2" /><path d="M5 8.3h.01M8 8.3h.01M11 8.3h.01M14 8.3h.01M6.5 11.6h7" /></svg>,
  settings: <svg {...iconProps}><path d="M3 6h7.5M14 6h3M3 10h2.5M8 10h9M3 14h6.5M13 14h4" /><circle cx="12.4" cy="6" r="1.6" /><circle cx="6.4" cy="10" r="1.6" /><circle cx="11.4" cy="14" r="1.6" /></svg>,
};
const pages = {
  dashboard: { label: '总览', title: '监控总览', component: Dashboard },
  layouts: { label: '窗口布局', title: '窗口布局', component: Layouts },
  rules: { label: '监控提醒', title: '监控提醒', component: Rules },
  input: { label: '输入设备', title: '输入设备与自动挂机', component: Input },
  settings: { label: '设置', title: '设置', component: Settings },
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
  useEffect(() => {
    const update = () => setPage(getPage());
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  useEffect(() => { document.title = title + ' · 堡垒之夜后台乐高挂机器'; }, [title]);

  return <div className="shell" data-connected={app.connected ? 'true' : 'false'} data-live={app.live ? 'true' : 'false'} data-demo={app.demo ? 'true' : 'false'}>
    <aside className="sidebar">
      <div className="brand"><span className="brand-icon" aria-hidden="true"><img src={appIcon} alt="" /></span>
        <div><b>堡垒之夜后台乐高挂机器</b><small>单 PC 工作台</small></div></div>
      <nav aria-label="主导航">{Object.entries(pages).map(([key, item]) => <a key={key} href={'#/' + key}
        aria-current={key === page ? 'page' : undefined}>{icons[key as keyof typeof icons]}{item.label}</a>)}</nav>
      <div className="sidebar-footer"><span>监控目标</span><b>堡垒之夜</b></div>
    </aside>
    <main>
      <div className="page" key={String(app.demo) + page}>
        <div className="page-header"><h1>{title}</h1>
          <div className="page-meta">
            {app.automation?.runId && <Action console={app} name="global-stop" variant="danger" onClick={() => {
              const runId = app.automation?.runId;
              if (runId) void app.run('global-stop', async () => app.publishAutomation(await app.api.stopAutomation(runId)), '自动挂机已停止');
            }}>停止自动输入</Action>}
            {app.lastSync && <span>最近采样 {app.lastSync}</span>}
          </div>
        </div>
        <PageComponent console={app} />
      </div>
      {/* 演示模式入口不再对用户显示，仅保留给自动化冒烟测试使用 */}
      <button type="button" hidden onClick={app.toggleDemo} disabled={!!app.pending || !!app.automation?.runId}>{app.demo ? '退出演示' : '打开演示'}</button>
    </main>
    {app.feedback && <div className={'toast ' + (app.feedback.bad ? 'bad' : 'ok')}
      role={app.feedback.bad ? 'alert' : 'status'}>{app.feedback.message}</div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);

