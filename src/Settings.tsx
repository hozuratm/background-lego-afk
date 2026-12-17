import { useRef, useState } from 'react';
import { download, parseConfig, risk } from './model';
import type { Console } from './useConsole';
import { Action, Check, Field, Panel } from './ui';

const desktopLabels = {
  autoStart: '开机自动启动', trayEnabled: '关闭窗口后在托盘运行', minimizeToTray: '最小化到托盘',
} as const;

export function Settings({ console: app }: { console: Console }) {
  const [refreshDraft, setRefreshDraft] = useState<number | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const refreshMs = refreshDraft ?? app.config.refreshMs;

  return <>
    <div className="grid two">
      <Panel title="桌面设置">
        <div className="stack">{Object.entries(desktopLabels).map(([key, label]) => {
          const setting = key as keyof typeof desktopLabels;
          return <Check key={key} checked={app.desktop[setting]}
            disabled={app.demo || !window.desktop || !!app.pending || (setting === 'minimizeToTray' && !app.desktop.trayEnabled)}
            onChange={next => void app.run(key, () => app.saveDesktop({ ...app.desktop, [setting]: next }), '桌面设置已更新')}>{label}</Check>;
        })}</div>
        {(!window.desktop || app.demo) && <p className="muted-text">请在 Electron 的实时模式下修改系统设置。</p>}
      </Panel>
      <Panel title="配置">
        <Field label="刷新间隔（1000–60000 ms）"><input type="number" min="1000" max="60000" value={Number.isNaN(refreshMs) ? '' : refreshMs}
          onChange={event => setRefreshDraft(event.target.valueAsNumber)} /></Field>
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
    </div>
    <Panel title="合规风险"><p className="risk">{risk}</p></Panel>
  </>;
}
