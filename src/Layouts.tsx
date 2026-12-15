import { useState } from 'react';
import type { Console } from './useConsole';
import type { Display, Layout, Preset } from './types';
import { id, validLayout } from './model';
import { Action, Check, Confirm, Empty, Field, Panel } from './ui';

const empty = { x: 0, y: 0, width: 640, height: 360 };
const dimensions = { x: '横坐标 x', y: '纵坐标 y', width: '宽度', height: '高度' } as const;
const size = (rect: Layout['rect']) => `${rect.width} × ${rect.height} · (${rect.x}, ${rect.y})`;
const fromDisplay = (display: Display, kind: string): Layout => {
  const { x, y, width, height } = display.workArea;
  if (kind === 'small') {
    const w = Math.min(640, width);
    const h = Math.min(360, height);
    return { displayId: display.id, rect: { x: x + width - w, y: y + height - h, width: w, height: h }, activate: false };
  }
  return { displayId: display.id, rect: { x, y, width, height }, activate: kind === 'front' };
};

export function Layouts({ console: app }: { console: Console }) {
  const displays = app.snapshot?.displays ?? [];
  const win = app.snapshot?.window;
  const primary = displays.find(display => display.primary) ?? displays[0];
  const secondary = displays.find(display => display.id !== primary?.id);
  const [draft, setDraft] = useState<Layout | null>(null);
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState(false);
  const value = draft ?? { displayId: win?.displayId ?? primary?.id ?? '', rect: win?.rect ?? empty, activate: false };
  const display = displays.find(item => item.id === value.displayId);
  const editable = !!win && app.connected;
  const valid = validLayout(value) && !!display;
  const apply = (key: string, layout: Layout) => {
    void app.run(key, () => app.api.layout(layout), '布局已应用');
  };
  const save = (key: string, layout: Layout) => {
    void app.run(key, async () => {
      const preset: Preset = { ...layout, name: name.trim(), id: id() };
      await app.saveConfig({ ...app.config, presets: [...app.config.presets, preset] });
      setName('');
    }, '预设已保存');
  };
  const builtins = [
    { key: 'dual', name: '双屏布局', target: secondary, hint: '使用第二块显示器的工作区' },
    { key: 'small', name: '单屏小窗', target: display ?? primary, hint: '停靠在目标显示器右下角' },
    { key: 'front', name: '全屏前台', target: display ?? primary, hint: '铺满工作区并请求前台' },
  ];

  return <>
    <Panel title="当前游戏窗口" meta={<span className="muted-text">虚拟桌面物理像素</span>}>
      {win ? <p className="details">{size(win.rect)} · {displays.find(display => display.id === win.displayId)?.name ?? win.displayId}</p> :
        <Empty>未检测到游戏窗口</Empty>}
      <div className="actions">
        <Action console={app} name="min" disabled={!editable || !!win?.minimized} onClick={() => void app.run('min', app.api.minimize, '窗口已最小化')}>最小化</Action>
        <Action console={app} name="restore" disabled={!editable || (!win?.minimized && win?.responsive !== false)} onClick={() => {
          if (win?.responsive === false) setConfirm(true);
          else void app.run('restore', app.api.restore, '窗口已恢复');
        }}>恢复窗口</Action>
        <Action console={app} name="top" disabled={!editable} onClick={() => void app.run('top', () => app.api.topmost(!win?.topmost), win?.topmost ? '已取消置顶' : '窗口已置顶')}>
          {win?.topmost ? '取消置顶' : '置顶'}
        </Action>
      </div>
    </Panel>
    <div className="grid layout-grid">
      <Panel title="自定义布局">
        <div className="stack">
          <Field label="目标显示器"><select value={value.displayId} onChange={event => {
            const next = displays.find(item => item.id === event.target.value);
            if (next) setDraft({ ...fromDisplay(next, 'small'), activate: value.activate });
          }}><option value="">选择显示器</option>
            {!display && value.displayId && <option value={value.displayId}>显示器不可用</option>}
            {displays.map(item => <option key={item.id} value={item.id}>{item.name}{item.primary ? '（主屏）' : ''}</option>)}</select></Field>
          <div className="grid two no-gap">
            {Object.entries(dimensions).map(([key, label]) => {
              const field = key as keyof Layout['rect'];
              const current = value.rect[field];
              return <Field label={label} key={key}><input type="number" step="1" value={Number.isNaN(current) ? '' : current}
                onChange={event => setDraft({ ...value, rect: { ...value.rect, [field]: event.target.valueAsNumber } })} /></Field>;
            })}
          </div>
          <Check checked={value.activate} onChange={activate => setDraft({ ...value, activate })}>应用时激活窗口</Check>
          <div className="actions"><Action console={app} name="apply" variant="primary" disabled={!editable || !valid} onClick={() => apply('apply', value)}>应用布局</Action>
            <button type="button" onClick={() => setDraft(null)}>读取当前坐标</button></div>
          <Field label="预设名称"><input maxLength={64} value={name} placeholder="例如 右下角小窗" onChange={event => setName(event.target.value)} /></Field>
          <div className="actions">
            <Action console={app} name="save-current" disabled={!name.trim() || !win} onClick={() => {
              if (win) save('save-current', { displayId: win.displayId, rect: win.rect, activate: false });
            }}>保存当前布局</Action>
            <Action console={app} name="save-draft" disabled={!name.trim() || !valid} onClick={() => save('save-draft', value)}>保存自定义布局</Action>
          </div>
        </div>
      </Panel>
      <Panel title="布局预设" meta={<span className="muted-text">{app.config.presets.length} 个已保存</span>}>
        {builtins.map(item => <div key={item.key} className="preset">
          <div><b>{item.name}</b><small>{item.target ? item.hint : '目标显示器不可用'}</small></div>
          <Action console={app} name={item.key} disabled={!editable || !item.target} onClick={() => {
            if (item.target) apply(item.key, fromDisplay(item.target, item.key));
          }}>应用</Action>
        </div>)}
        {app.config.presets.map(preset => {
          const present = displays.some(item => item.id === preset.displayId);
          return <div key={preset.id} className="preset">
            <div><b>{preset.name}</b><small>{size(preset.rect)}{present ? '' : ' · 显示器不可用'}</small></div>
            <div className="actions"><Action console={app} name={preset.id} disabled={!editable || !present} onClick={() => apply(preset.id, preset)}>应用</Action>
              <Action console={app} name={'remove-' + preset.id} onClick={() => void app.run('remove-' + preset.id, () => app.saveConfig({
                ...app.config, presets: app.config.presets.filter(item => item.id !== preset.id),
              }), '预设已移除')}>移除</Action></div>
          </div>;
        })}
      </Panel>
    </div>
    {confirm && <Confirm title="尝试恢复无响应窗口？" description="后端会请求恢复窗口，操作可能失败。" onCancel={() => setConfirm(false)} onConfirm={() => {
      setConfirm(false);
      void app.run('restore', app.api.restore, '已发送恢复请求');
    }} />}
  </>;
}

