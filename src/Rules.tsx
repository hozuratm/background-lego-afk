import { useEffect, useState } from 'react';
import type { Console } from './useConsole';
import type { Notice, Rule, RuleKind } from './types';
import { date, ruleLabels } from './model';
import { Action, Check, Empty, Field, Panel, Status } from './ui';

const thresholds: Partial<Record<RuleKind, string>> = {
  window_blur: '持续秒数', cpu_high: 'CPU 百分比', memory_high: '内存 MiB', gpu_high: 'GPU 百分比',
};
const initial: Omit<Rule, 'id'> = { kind: 'window_blur', enabled: true, threshold: 60, intervalMs: 1500 };

export function Rules({ console: app }: { console: Console }) {
  const { api, connected, revision } = app;
  const [rules, setRules] = useState<Rule[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [draft, setDraft] = useState<Omit<Rule, 'id'> & { id?: string }>(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const unit = thresholds[draft.kind];
  const valid = Number.isInteger(draft.intervalMs) && draft.intervalMs >= 500 && draft.intervalMs <= 60000 &&
    (!unit || (typeof draft.threshold === 'number' && draft.threshold > 0 && Number.isFinite(draft.threshold) &&
      (!unit.includes('百分比') || draft.threshold <= 100)));

  useEffect(() => {
    if (!connected) {
      setRules([]);
      setNotices([]);
      setLoading(false);
      return;
    }
    let current = true;
    setLoading(true);
    setError('');
    Promise.all([api.rules(), api.notices()]).then(([nextRules, nextNotices]) => {
      if (!current) return;
      setRules(nextRules);
      setNotices(nextNotices);
    }).catch((error: Error) => { if (current) setError(error.message); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [api, connected, revision]);

  return <>
    <div className="grid layout-grid">
      <Panel title="提醒规则" meta={loading ? '读取中…' : undefined}>
        {error && connected && <p role="alert">{error}</p>}
        {!rules.length && !loading && <Empty>{connected ? '暂无规则' : '连接后可查看规则'}</Empty>}
        {rules.map(rule => <div className="preset" key={rule.id}>
          <div><b>{ruleLabels[rule.kind]}</b><small>{rule.threshold === null ? '状态变化' : `${thresholds[rule.kind]} · ${rule.threshold}`} / {rule.intervalMs} ms</small></div>
          <div className="actions">
            <Check checked={rule.enabled} disabled={!!app.pending || !connected} onChange={enabled => void app.run('toggle-' + rule.id, async () => {
              const saved = await api.updateRule({ ...rule, enabled });
              setRules(current => current.map(item => item.id === saved.id ? saved : item));
            }, enabled ? '规则已启用' : '规则已停用')}>启用</Check>
            <button type="button" onClick={() => setDraft(rule)}>编辑</button>
            <Action console={app} name={'delete-' + rule.id} disabled={!connected} onClick={() => void app.run('delete-' + rule.id, async () => {
              await api.deleteRule(rule.id);
              if (draft.id === rule.id) setDraft(initial);
            }, '规则已删除')}>删除</Action>
          </div>
        </div>)}
      </Panel>
      <Panel title={draft.id ? '编辑规则' : '新增规则'}>
        <div className="stack">
          <Field label="触发条件"><select value={draft.kind} onChange={event => {
            const kind = event.target.value as RuleKind;
            setDraft({ ...draft, kind, threshold: thresholds[kind] ? (kind === 'memory_high' ? 4096 : 60) : null });
          }}>{Object.entries(ruleLabels).map(([kind, label]) => <option value={kind} key={kind}>{label}</option>)}</select></Field>
          {unit && <Field label={unit}><input type="number" min="0" value={draft.threshold ?? ''} onChange={event => setDraft({
            ...draft, threshold: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : null,
          })} /></Field>}
          <Field label="检测间隔（500–60000 ms）"><input type="number" min="500" max="60000"
            value={Number.isNaN(draft.intervalMs) ? '' : draft.intervalMs} onChange={event => setDraft({ ...draft, intervalMs: event.target.valueAsNumber })} /></Field>
          <div className="actions">
            <Action console={app} variant="primary" name="save-rule" disabled={!valid || !connected} onClick={() => void app.run('save-rule', async () => {
              if (draft.id) await api.updateRule({ ...draft, id: draft.id });
              else await api.addRule(draft);
              setDraft(initial);
            }, '规则已保存')}>保存规则</Action>
            {draft.id && <button type="button" onClick={() => setDraft(initial)}>取消编辑</button>}
          </div>
        </div>
      </Panel>
    </div>
    <Panel title="提醒方式">
      <div className="actions">
        <Check checked={app.config.sound} disabled={!!app.pending} onChange={sound => void app.run('sound', () => app.saveConfig({ ...app.config, sound }), '声音提醒设置已保存')}>声音提醒</Check>
        <Check checked={app.config.windowsNotifications} disabled={!!app.pending} onChange={windowsNotifications => void app.run('notifications', () => app.saveConfig({ ...app.config, windowsNotifications }), '系统通知设置已保存')}>Windows 系统通知</Check>
      </div>
      <p className="muted-text">提醒由后端发送。离线时设置保存在本机。</p>
    </Panel>
    <Panel title="提醒历史" meta="最近 100 条">
      {!notices.length && !loading && <Empty>{connected ? '暂无提醒记录' : '连接后可查看提醒历史'}</Empty>}
      {notices.map(notice => <div className="preset" key={notice.id}>
        <div><b>{notice.message}</b><small>{date(notice.at)}</small></div>
        <Status tone={notice.severity === 'error' ? 'bad' : 'warn'}>{ruleLabels[notice.kind]}</Status>
      </div>)}
    </Panel>
  </>;
}

