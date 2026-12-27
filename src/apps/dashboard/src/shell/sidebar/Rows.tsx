import type { ReactNode } from 'react';

// The sidebar's work, whoever looks: a group (a repo, an application) and
// its rows (an issue, a request).

export function GroupHead({ color, name, count, children }: { color: string; name: string; count: number; children?: ReactNode }) {
  return (
    <div className="grp">
      <span className="sq" style={{ background: color }} />
      <b>{name}</b>
      <span className="n">{count}</span>
      {children}
    </div>
  );
}

export interface SideRowProps {
  id?: string;
  className?: string;
  mark: ReactNode;
  title: string;
  hint?: string;
  current: boolean;
  age?: ReactNode;
  sub: ReactNode;
  last?: string;
  open(): void;
}

export function SideRow({ id, className = '', mark, title, hint, current, age, sub, last, open }: SideRowProps) {
  return (
    <button className={`item ${className}`} data-id={id} aria-current={current} title={hint} onClick={open}>
      {mark}
      <span className="t">{title}</span>
      {age}
      <span className="sub">{sub}</span>
      {last ? <span className="last">{last}</span> : null}
    </button>
  );
}
