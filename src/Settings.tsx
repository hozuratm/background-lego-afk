import { useEffect, useRef, useState } from 'react';
import { date, download, levels, parseConfig, risk } from './model';
import type { DesktopSettings, Level, Log } from './types';
import type { Console } from './useConsole';
import { Action, Check, Confirm, Empty, Field, Panel, Status } from './ui';

const desktopLabels: Record<keyof DesktopSettings, string> = {
  autoStart: '开机自动启动', trayEnabled: '关闭窗口后在托盘运行', minimizeToTray: '最小化到托盘',
};

export function Settings({ console: app }: { console: Console }) {
  const { api, connected, revision } = app;
  const [level, setLevel] = useState<Level | ''>('');
  const [logs, setLogs] = useState<Log[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [refreshDraft, setRefreshDraft] = useState<number | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const refreshMs = refreshDraft ?? app.config.refreshMs;

  useEffect(() => {
    if (!connected) {
      setLoading(false);
      setLogs([]);
      return;
    }
    let current = true;
    setLoading(true);
    setError('');
    api.logs(level).then(next => { if (current) setLogs(next); })
      .catch((error: Error) => { if (current) setError(error.message); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [api, connected, level, revision]);

  return <>
    <div className="grid two">
      <Panel title="桌面设置">
        <div className="stack">{Object.entries(desktopLabels).map(([key, label]) => {
          const setting = key as keyof DesktopSettings;
          return <Check key={key} checked={app.desktop[setting]}
            disabled={app.demo || !window.desktop || !!app.pending || (setting === 'minimizeToTray' && !app.desktop.trayEnabled)}
            onChange={next => void app.run(key, () => app.saveDesktop({ ...app.desktop, [setting]: next }), '桌面设置已更新')}>{label}</Check>;
        })}</div>
        {(!window.desktop || app.demo) && <p className="muted-text">请在 Electron 的实时模式下修改系统设置。</p>}
      </Panel>
      <Panel title="服务连接">
        <Status tone={app.demo ? 'warn' : connected ? 'ok' : app.backend?.state === 'failed' ? 'bad' : app.backend?.state === 'starting' ? 'warn' : 'muted'}>
          {app.demo ? '本地演示' : connected ? '后端已连接'
            : app.backend?.state === 'failed' ? '后端启动失败'
            : app.backend?.state === 'starting' ? '后端正在启动…'
            : '后端服务未连接'}
        </Status>
        <p className="muted-text">{app.demo ? '正在使用模拟数据' : app.live ? 'WebSocket 已连接' : 'WebSocket 未连接'}</p>
        {!app.demo && app.backend?.reason && <p className="muted-text" role="alert">{app.backend.reason}</p>}
        {!app.demo && app.backend?.state === 'failed' && <Action console={app} name="backend-retry" onClick={() => void app.run('backend-retry',
          async () => { await app.retryBackend(); }, '已请求重新启动后端')}>重试启动后端</Action>}
        {app.lastSync && <p className="muted-text">最后采样 {app.lastSync}</p>}
        <Action console={app} name="settings-refresh" onClick={() => void app.run('settings-refresh', () =>
          app.api.snapshot().then(() => undefined), '服务响应正常')}>测试连接</Action>
      </Panel>
    </div>
    <Panel title="配置">
      <div className="grid two">
        <Field label="刷新间隔（1000–60000 ms）"><input type="number" min="1000" max="60000" value={Number.isNaN(refreshMs) ? '' : refreshMs}
          onChange={event => setRefreshDraft(event.target.valueAsNumber)} /></Field>
        <Field label="日志记录级别"><select value={app.config.logLevel} disabled={!!app.pending} onChange={event => {
          const logLevel = event.target.value as Level;
          void app.run('log-level', () => app.saveConfig({ ...app.config, logLevel }), '日志级别已保存');
        }}>{Object.entries(levels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      </div>
      <div className="actions top-gap">
        <Action console={app} name="refresh-ms" variant="primary" disabled={!Number.isInteger(refreshMs) || refreshMs < 1000 || refreshMs > 60000}
          onClick={() => void app.run('refresh-ms', async () => {
            await app.saveConfig({ ...app.config, refreshMs });
            setRefreshDraft(null);
          }, '刷新间隔已保存')}>保存刷新间隔</Action>
        <Action console={app} name="export-config" onClick={() => void app.run('export-config', async () =>
          download(new Blob([JSON.stringify(app.config, null, 2)], { type: 'application/json' }), 'window-console-config.json'), '已发起配置下载')}>导出配置</Action>
        <Action console={app} name="import-config" onClick={() => file.current?.click()}>导入配置</Action>
        <input ref={file} hidden type="file" accept="application/json,.json" onChange={event => {
          const candidate = event.target.files?.[0];
          event.target.value = '';
          if (candidate) void app.run('import-config', async () => {
            if (candidate.size > 1024 * 1024) throw new Error('配置文件超过 1 MiB');
            let config;
            try { config = parseConfig(await candidate.text()); }
            catch { throw new Error('配置格式无效'); }
            await app.saveConfig(config);
            setRefreshDraft(null);
          }, '配置已导入');
        }} />
      </div>
    </Panel>
    <Panel title="日志" meta={loading ? '读取中…' : '最多 200 条'}>
      <div className="actions">
        <Field label="筛选级别"><select value={level} onChange={event => setLevel(event.target.value as Level | '')}>
          <option value="">全部</option>{Object.entries(levels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></Field>
        <Action console={app} name="reload-logs" disabled={!connected} onClick={() => void app.run('reload-logs', async () =>
          setLogs(await api.logs(level)), '日志已刷新')}>刷新</Action>
        <Action console={app} name="export-logs" disabled={!connected} onClick={() => void app.run('export-logs', async () =>
          download(await api.exportLogs(level), 'window-console-logs.json'), '已发起日志下载')}>导出筛选结果</Action>
        <Action console={app} name="clear-logs" variant="danger" disabled={!connected} onClick={() => setConfirm(true)}>清空日志</Action>
      </div>
      {error && connected && <p role="alert">{error}</p>}
      {logs.length > 0 ? <div className="table-wrap"><table>
        <thead><tr><th>时间</th><th>级别</th><th>消息</th></tr></thead>
        <tbody>{logs.map(log => <tr key={log.id}><td>{date(log.at)}</td><td>{levels[log.level]}</td><td>{log.message}</td></tr>)}</tbody>
      </table></div> : !loading && <Empty>{connected ? '暂无符合条件的日志' : '连接后可查看日志'}</Empty>}
    </Panel>
    <Panel title="合规风险"><p className="risk">{risk}</p></Panel>
    {confirm && <Confirm title="清空全部日志？" description="这会删除全部级别的服务日志，无法撤销。" onCancel={() => setConfirm(false)}
      onConfirm={() => {
        setConfirm(false);
        void app.run('clear-logs', async () => { await api.clearLogs(); setLogs([]); }, '日志已清空');
      }} />}
  </>;
}

