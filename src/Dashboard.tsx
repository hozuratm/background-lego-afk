import type { Console } from './useConsole';
import type { Resources } from './types';
import { date, duration } from './model';
import { Empty, Panel, Status } from './ui';

const value = (amount: number | null | undefined, unit: string) =>
  typeof amount === 'number' ? `${amount.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}${unit}` : '—';

function ResourceRow({ label, amount, unit }: { label: string; amount?: number | null; unit: string }) {
  return <div className="metric"><div><span>{label}</span><strong>{value(amount, unit)}</strong></div>
    {unit === '%' && typeof amount === 'number' && <progress max={100} value={amount} aria-label={label} />}
  </div>;
}
function ResourcePanel({ title, data }: { title: string; data?: Resources | null }) {
  return <Panel title={title}>
    <ResourceRow label="CPU" amount={data?.cpuPercent} unit="%" />
    <ResourceRow label="内存" amount={data?.memoryMiB} unit=" MiB" />
    <ResourceRow label="GPU" amount={data?.gpuPercent} unit="%" />
  </Panel>;
}

export function Dashboard({ console }: { console: Console }) {
  const { snapshot } = console;
  const win = snapshot?.window;
  const notice = snapshot?.latest;
  const deviceKinds = { keyboard: '键盘', mouse: '鼠标', controller: '手柄' } as const;
  return <>
    <div className="grid three">
      <Panel title="堡垒之夜进程">
        <Status tone={snapshot?.status.running ? 'ok' : 'muted'}>{snapshot?.status.running ? '运行中' : snapshot ? '未运行' : '未检测'}</Status>
        <p className="headline">{duration(snapshot?.status.startedAt ?? null)}</p><p className="muted-text">运行时长</p>
      </Panel>
      <Panel title="游戏窗口">
        <Status tone={!win ? 'muted' : win.responsive === false ? 'bad' : win.minimized || !win.focused ? 'warn' : 'ok'}>
          {win ? '已检测到' : snapshot ? '未找到' : '未检测'}
        </Status>
        <p className="details">{win ? [win.minimized ? '已最小化' : '已显示', win.focused ? '已聚焦' : '已失焦',
          win.responsive === null ? '响应未知' : win.responsive ? '响应正常' : '无响应'].join(' · ') : '—'}</p>
      </Panel>
      <Panel title="当前前台窗口">
        <Status tone={!snapshot?.foreground ? 'muted' : snapshot.foreground.isFortnite ? 'ok' : 'warn'}>
          {!snapshot?.foreground ? '未检测' : snapshot.foreground.isFortnite ? '堡垒之夜在前台' : '其他窗口在前台'}
        </Status>
        <p className="details">{snapshot?.foreground?.title || '—'}</p>
      </Panel>
    </div>
    <div className="grid two"><ResourcePanel title="堡垒之夜资源" data={snapshot?.game} />
      <ResourcePanel title="系统资源" data={snapshot?.system} /></div>
    <div className="grid two">
      <Panel title="输入设备">
        {Object.entries(deviceKinds).map(([kind, label]) => {
          const devices = snapshot?.devices.filter(device => device.kind === kind) ?? [];
          const active = devices.filter(device => device.connected).length;
          return <div className="kv" key={kind}><span>{label}</span>
            <Status tone={active ? 'ok' : devices.length ? 'warn' : 'muted'}>
              {active ? `${active} 个已连接` : devices.length ? '已断开' : '未检测'}
            </Status></div>;
        })}
      </Panel>
      <Panel title="最近提醒">
        {notice ? <><Status tone={notice.severity === 'error' ? 'bad' : 'warn'}>{notice.severity === 'error' ? '异常' : '警告'}</Status>
          <p>{notice.message}</p><time>{date(notice.at)}</time></> : <Empty>{snapshot ? '暂无提醒' : '等待监控数据'}</Empty>}
      </Panel>
    </div>
  </>;
}

