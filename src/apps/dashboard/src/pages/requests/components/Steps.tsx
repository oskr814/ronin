import { Glyph } from '@ui/components/Glyph.js';
import { useLayoutEffect, useRef } from 'react';

// The phases a request goes through (phases.ts): whole in its page, and as a
// line in the list.

export interface StepsAt {
  cur: number;
  tone: string;
  labels: string[];
  // It's being worked now: the step's ring goes round (#1467).
  busy?: boolean;
}

export function MiniSteps({ cur, tone, labels }: StepsAt) {
  return (
    <span className="pd-mini" aria-hidden="true">
      {labels.map((_, i) => (
        <i key={i} className={i < cur ? 'ok' : i === cur ? tone : ''} />
      ))}
    </span>
  );
}

export function Steps({ cur, tone, labels, busy = false }: StepsAt) {
  const bar = useRef<HTMLDivElement>(null);
  // Where they don't all fit, the one it's on is in view.
  useLayoutEffect(() => {
    const el = bar.current;
    const now = el?.querySelectorAll<HTMLElement>('.st')[Math.min(cur, labels.length - 1)];
    if (el && now) el.scrollLeft = now.offsetLeft - el.offsetLeft + now.offsetWidth - el.clientWidth + 16;
  }, [cur, labels.length]);

  return (
    <div className="pd-steps" ref={bar}>
      {labels.map((label, i) => {
        const cls = i < cur ? 'ok' : i === cur ? tone : '';
        return [
          i ? <span key={`l${i}`} className={`ln ${i <= cur ? 'ok' : ''}`} /> : null,
          <span key={i} className={`st ${cls}${busy && i === cur ? ' working' : ''}`}>
            <span className="b">{cls === 'ok' ? <Glyph name="check" /> : i + 1}</span>
            {label}
          </span>,
        ];
      })}
    </div>
  );
}
