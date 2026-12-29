import type { ReactNode } from 'react';
import { hideTip, tip } from '@apps/dashboard/src/lib/tip.js';

// An icon of the folded sidebar (#1077). Pointed at or reached with the
// keyboard, it says its name or, with `detail`, all there is to know of it.
export function RailButton({ name, detail, on, go, children }: { name: string; detail?: string; on?: boolean; go(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={name}
      aria-description={detail}
      aria-current={on}
      {...tip(detail ?? name)}
      onClick={() => {
        hideTip();
        go();
      }}
    >
      {children}
    </button>
  );
}
