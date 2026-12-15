import { useEffect, useRef, type ReactNode } from 'react';
import type { Console } from './useConsole';

export function Panel({ title, meta, children }: { title: string; meta?: ReactNode; children: ReactNode }) {
  return <section className="panel"><header><h2>{title}</h2>{meta}</header>{children}</section>;
}
export function Status({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'muted'; children: ReactNode }) {
  return <span className={'status ' + tone}><i />{children}</span>;
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}
export function Check({ checked, onChange, children, disabled }: {
  checked: boolean; onChange: (checked: boolean) => void; children: ReactNode; disabled?: boolean;
}) {
  return <label className="check"><input type="checkbox" checked={checked} disabled={disabled}
    onChange={event => onChange(event.target.checked)} />{children}</label>;
}
export function Action({ console, name, onClick, disabled, variant, children }: {
  console: Console; name: string; onClick: () => void; disabled?: boolean; variant?: 'primary' | 'danger'; children: ReactNode;
}) {
  return <button type="button" className={variant} onClick={onClick} disabled={disabled || !!console.pending}
    aria-busy={console.pending === name}>{console.pending === name ? '处理中…' : children}</button>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Confirm({ title, description, onCancel, onConfirm }: {
  title: string; description: string; onCancel: () => void; onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby="confirm-title" onCancel={event => { event.preventDefault(); onCancel(); }}>
    <h2 id="confirm-title">{title}</h2><p>{description}</p>
    <div className="actions">
      <button type="button" autoFocus onClick={onCancel}>取消</button>
      <button type="button" className="danger" onClick={onConfirm}>确认</button>
    </div>
  </dialog>;
}

