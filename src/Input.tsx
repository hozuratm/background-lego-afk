import { useEffect, useState } from 'react';
import type { Console } from './useConsole';
import type { AutomationProfile, MacroStep } from './types';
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
// 默认进入“键盘鼠标操作”录制模式（步骤为空，点击开始录制后采集键盘与鼠标操作）。
const initial: AutomationProfile = { input: { kind: 'macro', steps: [] }, holdMs: 60, intervalMs: 200, durationSeconds: 300 };
const mouseLabels = { left: '鼠标左键', right: '鼠标右键', middle: '鼠标中键' } as const;
const macroStepLabel = (step: MacroStep) => (step.type === 'mouse' ? mouseLabels[step.button] : step.code);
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
  const [macroRecording, setMacroRecording] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const input = profile.input;
  const { snapshot, automation } = app;
  const stick = input.kind === 'stick' ? input : null;
  const alternate = input.kind === 'alternate' ? input : null;
  const cycle = input.kind === 'cycle' ? input : null;
  const macro = input.kind === 'macro' ? input : null;
  const cyclic = !!alternate || !!cycle;
  const running = automation?.state === 'running';
  const valid = Number.isInteger(profile.holdMs) && profile.holdMs >= 50 && profile.holdMs <= 10000 &&
    Number.isInteger(profile.intervalMs) && profile.intervalMs > profile.holdMs && profile.intervalMs <= 60000 &&
    Number.isInteger(profile.durationSeconds) && profile.durationSeconds >= 1 && profile.durationSeconds <= 14400 &&
    (input.kind === 'keyboard' ? codeSet.has(input.code)
      : input.kind === 'alternate' ? codeSet.has(input.leftCode) && codeSet.has(input.rightCode) && input.leftCode !== input.rightCode
      : input.kind === 'cycle' ? input.codes.length >= 2 && input.codes.length <= 8 && input.codes.every(code => codeSet.has(code)) && new Set(input.codes).size === input.codes.length
      : input.kind === 'macro' ? input.steps.length > 0 && input.steps.every(step => (step.type === 'mouse' ? ['left', 'right', 'middle'].includes(step.button) : codeSet.has(step.code)))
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

  // 键盘鼠标操作录制：捕获键盘按键与非控制区的鼠标左/右/中键按下，步骤数量不设上限；Esc 或“停止录制”结束。
  useEffect(() => {
    if (!macroRecording) return;
    const isControl = (target: EventTarget | null) => {
      const element = target as Element | null;
      return !!element && typeof element.closest === 'function' && !!element.closest('[data-recording-control]');
    };
    const addStep = (step: MacroStep) => setProfile(current => current.input.kind === 'macro'
      ? { ...current, input: { ...current.input, steps: [...current.input.steps, step] } }
      : current);
    const onKeyDown = (event: KeyboardEvent) => {
      if (isControl(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.code === 'Escape') { setMacroRecording(false); return; }
      if (!codeSet.has(event.code)) return;
      addStep({ type: 'key', code: event.code });
    };
    const onMouseDown = (event: MouseEvent) => {
      if (isControl(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      const button = event.button === 0 ? 'left' : event.button === 2 ? 'right' : event.button === 1 ? 'middle' : null;
      if (!button) return;
      addStep({ type: 'mouse', button });
    };
    const onContextMenu = (event: MouseEvent) => {
      if (!isControl(event.target)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('contextmenu', onContextMenu, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('contextmenu', onContextMenu, true);
    };
  }, [macroRecording]);

  function startRecording(target: RecordingTarget) {
    (document.activeElement as HTMLElement | null)?.blur?.();
    setRecording(target);
  }

  function changeKind(next: string) {
    setRecording(null);
    setMacroRecording(false);
    if (next === 'stick') setProfile({ ...profile, input: { kind: 'stick', side: 'left', x: 0.4, y: 0 } });
    else if (next === 'alternate') setProfile(alternateDefaults(profile));
    else if (next === 'cycle') setProfile(cycleDefaults(profile));
    else if (next === 'macro') setProfile({ ...profile, input: { kind: 'macro', steps: [] }, holdMs: 60, intervalMs: 200 });
    else setProfile({ ...profile, input: { kind: 'keyboard', code: 'Space' } });
  }

  function removeMacroStep(index: number) {
    setProfile(current => current.input.kind === 'macro'
      ? { ...current, input: { ...current.input, steps: current.input.steps.filter((_, i) => i !== index) } }
      : current);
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
          <option value="macro">键盘鼠标操作</option><option value="keyboard">键盘按键</option><option value="alternate">左右交替移动</option><option value="cycle">左右前后+空格交替</option><option value="stick">手柄摇杆</option>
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
        </div></Field>) : macro ? null : <Field label="按键"><div className="actions">{keySelect(input.kind === 'keyboard' ? input.code : '', code => setProfile({
          ...profile, input: { kind: 'keyboard', code },
        }), 'code', '录制按键')}</div></Field>}
        {num('holdMs', alternate ? '每侧保持时间（50–10000 ms，默认 4000）' : cycle ? '每个按键保持时间（50–10000 ms，默认 4000）' : macro ? '每步保持时间（50–10000 ms）' : '保持时间（50–10000 ms）')}
        {num('intervalMs', cyclic ? '切换周期（大于保持时间，≤60000 ms，默认 4200）' : macro ? '步骤间隔（大于保持时间，≤60000 ms）' : '重复间隔（大于保持时间，≤60000 ms）')}
        {num('durationSeconds', '运行时限（1–14400 秒，最长 4 小时）')}
      </div>
      {macro && <>
        <div className="actions top-gap">
          <button type="button" data-recording-control disabled={running} aria-pressed={macroRecording}
            onClick={() => {
              if (macroRecording) { setMacroRecording(false); return; }
              setRecording(null);
              (document.activeElement as HTMLElement | null)?.blur?.();
              setMacroRecording(true);
            }}>{macroRecording ? '停止录制' : '开始录制'}</button>
          <button type="button" data-recording-control disabled={running || macroRecording || macro.steps.length === 0}
            onClick={() => setProfile({ ...profile, input: { kind: 'macro', steps: [] } })}>清空步骤</button>
          <span className="muted-text">共 {macro.steps.length} 步{macroRecording ? '（录制中：按键盘按键或点击鼠标左/右/中键，Esc 或“停止录制”结束）' : ''}</span>
        </div>
        {macro.steps.length > 0 ? <div className="stack top-gap" style={{ maxHeight: 260, overflowY: 'auto' }} data-macro-steps>
          {macro.steps.map((step, index) => <div className="kv" key={index}>
            <span>{index + 1}. {macroStepLabel(step)}</span>
            <button type="button" data-recording-control disabled={running || macroRecording}
              onClick={() => removeMacroStep(index)}>删除</button>
          </div>)}
        </div> : <p className="muted-text">点击“开始录制”后，在本窗口内按键盘按键或点击鼠标左/右/中键即可添加步骤，步骤数量不设上限。例如依次点击 10 次鼠标左键再按一次空格，即可组成“开 10 下枪跳一下”的循环操作。</p>}
      </>}
      {alternate && <p className="muted-text">
        当前模式：先向 <b>左</b>（{alternate.leftCode}）移动 {profile.holdMs} ms，松开 {Math.max(0, profile.intervalMs - profile.holdMs)} ms 后向 <b>右</b>（{alternate.rightCode}）移动 {profile.holdMs} ms，如此左右循环直到运行时限或手动停止。
        {recording && ' 正在录制：请按下目标按键（Esc 取消）。'}
      </p>}
      {cycle && <p className="muted-text">
        当前模式：按 {cycleLabels.map((item, i) => <span key={item.field}>{i > 0 && ' → '}{item.name}（{cycle.codes[i]}）</span>)} 的顺序循环，每个按键保持 {profile.holdMs} ms，松开 {Math.max(0, profile.intervalMs - profile.holdMs)} ms 后切换下一个，直到运行时限或手动停止。
        {recording && ' 正在录制：请按下目标按键（Esc 取消）。'}
      </p>}
      {!cyclic && recording && <p className="muted-text">正在录制：请按下目标按键（Esc 取消）。</p>}
      {!macro && <p className="muted-text">点击“录制按键”后按下键盘上的目标键即可自动填入（Esc 取消录制）。</p>}
      <div className="actions top-gap">
        <Action console={app} variant="primary" name="start" disabled={!canStart || macroRecording} onClick={() => setConfirm(true)}>启动自动挂机</Action>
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
