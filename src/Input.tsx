import { useEffect, useState } from 'react';
import type { Console } from './useConsole';
import type { AutomationProfile } from './types';
import { date, risk } from './model';
import { Action, Confirm, Empty, Field, Panel, Status } from './ui';

const names = { keyboard: '键盘', mouse: '鼠标', controller: '手柄' } as const;

// 与 backend/src/core/keys.mjs 支持的 KeyboardEvent.code 保持一致
const codes: string[] = [
  'Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Enter', 'Tab', 'Backspace', 'Escape', 'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown',
  'CapsLock', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
  ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`),
  ...Array.from({ length: 10 }, (_, i) => `Digit${i}`),
  ...Array.from({ length: 10 }, (_, i) => `Numpad${i}`),
  'NumpadEnter', 'NumpadMultiply', 'NumpadAdd', 'NumpadSubtract', 'NumpadDecimal', 'NumpadDivide',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
];
const codeSet = new Set(codes);

type RecordingTarget = 'code' | 'leftCode' | 'rightCode' | `cycle:${number}`;
const initial: AutomationProfile = { input: { kind: 'keyboard', code: 'Space' }, holdMs: 100, intervalMs: 3000, durationSeconds: 300 };
// 左右交替模式默认：先左（A）4 秒，再右（D）4 秒，中间松开 200 ms 后切换，循环执行。
const alternateDefaults = (profile: AutomationProfile): AutomationProfile => ({
  ...profile,
  input: { kind: 'alternate', leftCode: 'KeyA', rightCode: 'KeyD' },
  holdMs: 4000,
  intervalMs: 4200,
});
// 左右前后 + 空格五键循环模式默认：左(A) → 右(D) → 前(W) → 后(S) → 空格(Space)，每个 4 秒。
const cycleKeys = ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'Space'];
const cycleLabels = [
  { name: '左', field: '向左按键', record: '录制左移键' },
  { name: '右', field: '向右按键', record: '录制右移键' },
  { name: '前', field: '向前按键', record: '录制前移键' },
  { name: '后', field: '向后按键', record: '录制后移键' },
  { name: '空格', field: '空格按键', record: '录制空格键' },
];
const cycleDefaults = (profile: AutomationProfile): AutomationProfile => ({
  ...profile,
  input: { kind: 'cycle', codes: [...cycleKeys] },
  holdMs: 4000,
  intervalMs: 4200,
});

export function Input({ console: app }: { console: Console }) {
  const [profile, setProfile] = useState<AutomationProfile>(initial);
  const [recording, setRecording] = useState<RecordingTarget | null>(null);
  const [confirm, setConfirm] = useState(false);
  const input = profile.input;
  const { snapshot, automation } = app;
  const stick = input.kind === 'stick' ? input : null;
  const alternate = input.kind === 'alternate' ? input : null;
  const cycle = input.kind === 'cycle' ? input : null;
  const cyclic = !!alternate || !!cycle;
  const running = automation?.state === 'running';
  const valid = Number.isInteger(profile.holdMs) && profile.holdMs >= 50 && profile.holdMs <= 10000 &&
    Number.isInteger(profile.intervalMs) && profile.intervalMs > profile.holdMs && profile.intervalMs <= 60000 &&
    Number.isInteger(profile.durationSeconds) && profile.durationSeconds >= 1 && profile.durationSeconds <= 14400 &&
    (input.kind === 'keyboard' ? codeSet.has(input.code)
      : input.kind === 'alternate' ? codeSet.has(input.leftCode) && codeSet.has(input.rightCode) && input.leftCode !== input.rightCode
      : input.kind === 'cycle' ? input.codes.length >= 2 && input.codes.length <= 8 && input.codes.every(code => codeSet.has(code)) && new Set(input.codes).size === input.codes.length
      : ([input.x, input.y].every(value => Number.isFinite(value) && Math.abs(value) <= 1) && (input.x !== 0 || input.y !== 0)));
  const canStart = valid && app.connected && !!snapshot?.window && snapshot.window.responsive !== false &&
    !app.automationStale && !!automation?.supported && automation.state === 'idle';
  const conflict = snapshot?.input.possibleConflict;
  const num = (key: 'holdMs' | 'intervalMs' | 'durationSeconds', label: string) =>
    <Field label={label}><input type="number" value={Number.isNaN(profile[key]) ? '' : profile[key]}
      disabled={running} onChange={event => setProfile({ ...profile, [key]: event.target.valueAsNumber })} /></Field>;

  // 按键录制：录制期间在捕获阶段截获键盘事件，记录 KeyboardEvent.code；Esc 取消。
  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.code === 'Escape') { setRecording(null); return; }
      if (!codeSet.has(event.code)) return;
      setProfile(current => {
        if (recording === 'code') {
          return current.input.kind === 'keyboard'
            ? { ...current, input: { kind: 'keyboard', code: event.code } } : current;
        }
        if (recording === 'leftCode' || recording === 'rightCode') {
          return current.input.kind === 'alternate'
            ? { ...current, input: { ...current.input, [recording]: event.code } } : current;
        }
        if (current.input.kind !== 'cycle') return current;
        const index = Number(recording.slice('cycle:'.length));
        if (!Number.isInteger(index) || index < 0 || index >= current.input.codes.length) return current;
        return {
          ...current,
          input: { ...current.input, codes: current.input.codes.map((code, i) => (i === index ? event.code : code)) },
        };
      });
      setRecording(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording]);

  function startRecording(target: RecordingTarget) {
    (document.activeElement as HTMLElement | null)?.blur?.();
    setRecording(target);
  }

  function changeKind(next: string) {
    setRecording(null);
    if (next === 'stick') setProfile({ ...profile, input: { kind: 'stick', side: 'left', x: 0.4, y: 0 } });
    else if (next === 'alternate') setProfile(alternateDefaults(profile));
    else if (next === 'cycle') setProfile(cycleDefaults(profile));
    else setProfile({ ...profile, input: { kind: 'keyboard', code: 'Space' } });
  }

  const recordLabel = (target: RecordingTarget, idle: string) => recording === target ? '请按下按键…（Esc 取消）' : idle;
  const keySelect = (value: string, onChange: (code: string) => void, target: RecordingTarget, idle: string) => <>
    <select value={value} disabled={running} onChange={event => onChange(event.target.value)}>
      {codes.map(code => <option key={code}>{code}</option>)}
    </select>
    <button type="button" disabled={running} aria-pressed={recording === target}
      onClick={() => startRecording(target)}>{recordLabel(target, idle)}</button>
  </>;

  return <>
    <div className="grid two">
      <Panel title="设备连接">
        {Object.entries(names).map(([kind, name]) => {
          const devices = snapshot?.devices.filter(device => device.kind === kind) ?? [];
          return <div key={kind} className="device">
            <b>{name}</b>
            {devices.length ? devices.map(device => <div className="kv" key={device.id}>
              <span>{device.name}{kind === 'controller' && ` · 电量 ${device.batteryPercent === null ? '未知' : device.batteryPercent + '%'}`}</span>
              <Status tone={device.connected ? 'ok' : 'warn'}>{device.connected ? '已连接' : '已断开'}</Status>
            </div>) : <Status tone="muted">未检测</Status>}
          </div>;
        })}
      </Panel>
      <Panel title="前台与输入冲突">
        <p className="headline">{snapshot?.foreground?.title || '—'}</p>
        <Status tone={conflict === true ? 'warn' : conflict === false ? 'ok' : 'muted'}>
          {conflict === true ? '可能被前台窗口占用' : conflict === false ? '未发现冲突' : '输入归属未知'}
        </Status>
        <p className="muted-text">{snapshot?.input.message ?? '占用状态由后端提供。'}</p>
      </Panel>
    </div>
    <Panel title="自动挂机与后台模拟输入" meta={<Status tone={app.automationStale ? 'warn' : running ? 'ok' : automation?.state === 'error' ? 'bad' : 'muted'}>
      {app.automationStale ? '状态未确认' : running ? '运行中' : automation?.state === 'error' ? '异常' : automation?.supported ? '待启动' : '服务未就绪'}
    </Status>}>
      <p className="risk">{risk}</p>
      {automation?.message && <p>{automation.message}</p>}
      {automation?.endsAt && <p>预计结束于 {date(automation.endsAt)}</p>}
      {!automation?.supported && <Empty>后端连接后需要报告后台输入能力。</Empty>}
      <div className="grid three">
        <Field label="输入类型"><select value={input.kind} disabled={running} onChange={event => changeKind(event.target.value)}>
          <option value="keyboard">键盘按键</option><option value="alternate">左右交替移动</option><option value="cycle">左右前后+空格交替</option><option value="stick">手柄摇杆</option>
        </select></Field>
        {stick ? <>
          <Field label="摇杆"><select value={stick.side} disabled={running} onChange={event => setProfile({ ...profile, input: { ...stick, side: event.target.value as 'left' | 'right' } })}>
            <option value="left">左摇杆</option><option value="right">右摇杆</option>
          </select></Field>
          {(['x', 'y'] as const).map(axis => <Field key={axis} label={axis.toUpperCase() + ' 轴（−1 到 1）'}><input type="number" min="-1" max="1" step="0.1"
            value={Number.isNaN(stick[axis]) ? '' : stick[axis]} disabled={running}
            onChange={event => setProfile({ ...profile, input: { ...stick, [axis]: event.target.valueAsNumber } })} /></Field>)}
        </> : alternate ? <>
          <Field label="向左按键"><div className="actions">{keySelect(alternate.leftCode, code => setProfile({
            ...profile, input: { ...alternate, leftCode: code },
          }), 'leftCode', '录制左移键')}</div></Field>
          <Field label="向右按键"><div className="actions">{keySelect(alternate.rightCode, code => setProfile({
            ...profile, input: { ...alternate, rightCode: code },
          }), 'rightCode', '录制右移键')}</div></Field>
        </> : cycle ? cycleLabels.map((item, index) => <Field key={item.field} label={item.field}><div className="actions">
          {keySelect(cycle.codes[index] ?? '', code => setProfile({
            ...profile, input: { ...cycle, codes: cycle.codes.map((value, i) => (i === index ? code : value)) },
          }), `cycle:${index}`, item.record)}
        </div></Field>) : <Field label="按键"><div className="actions">{keySelect(input.kind === 'keyboard' ? input.code : '', code => setProfile({
          ...profile, input: { kind: 'keyboard', code },
        }), 'code', '录制按键')}</div></Field>}
        {num('holdMs', alternate ? '每侧保持时间（50–10000 ms，默认 4000）' : cycle ? '每个按键保持时间（50–10000 ms，默认 4000）' : '保持时间（50–10000 ms）')}
        {num('intervalMs', cyclic ? '切换周期（大于保持时间，≤60000 ms，默认 4200）' : '重复间隔（大于保持时间，≤60000 ms）')}
        {num('durationSeconds', '运行时限（1–14400 秒，最长 4 小时）')}
      </div>
      {alternate && <p className="muted-text">
        当前模式：先向 <b>左</b>（{alternate.leftCode}）移动 {profile.holdMs} ms，松开 {Math.max(0, profile.intervalMs - profile.holdMs)} ms 后向 <b>右</b>（{alternate.rightCode}）移动 {profile.holdMs} ms，如此左右循环直到运行时限或手动停止。
        {recording && ' 正在录制：请按下目标按键（Esc 取消）。'}
      </p>}
      {cycle && <p className="muted-text">
        当前模式：按 {cycleLabels.map((item, i) => <span key={item.field}>{i > 0 && ' → '}{item.name}（{cycle.codes[i]}）</span>)} 的顺序循环，每个按键保持 {profile.holdMs} ms，松开 {Math.max(0, profile.intervalMs - profile.holdMs)} ms 后切换下一个，直到运行时限或手动停止。
        {recording && ' 正在录制：请按下目标按键（Esc 取消）。'}
      </p>}
      {!cyclic && recording && <p className="muted-text">正在录制：请按下目标按键（Esc 取消）。</p>}
      <p className="muted-text">点击“录制按键”后按下键盘上的目标键即可自动填入（Esc 取消录制）。</p>
      <div className="actions top-gap">
        <Action console={app} variant="primary" name="start" disabled={!canStart} onClick={() => setConfirm(true)}>启动自动挂机</Action>
        <Action console={app} variant="danger" name="stop" disabled={!automation?.runId} onClick={() => {
          const runId = automation?.runId;
          if (runId) void app.run('stop', async () => app.publishAutomation(await app.api.stopAutomation(runId)), '自动挂机已停止');
        }}>停止任务</Action>
      </div>
      {confirm && <Confirm title="启动后台自动输入？" description={app.demo ? '演示只更新界面状态。' : '后端仅可向指定目标投递输入。请确认游戏平台规则允许此操作。'}
        onCancel={() => setConfirm(false)} onConfirm={() => {
          setConfirm(false);
          if (canStart) void app.run('start', async () => app.publishAutomation(await app.api.startAutomation(profile)), '自动挂机已启动');
        }} />}
    </Panel>
  </>;
}
