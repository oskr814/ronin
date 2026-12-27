import type { ReactNode } from 'react';

// An icon of the folded sidebar (#1077), with its name in the tooltip.
export function RailButton({ name, on, go, children }: { name: string; on?: boolean; go(): void; children: ReactNode }) {
  return (
    <button type="button" title={name} aria-label={name} aria-current={on} onClick={go}>
      {children}
    </button>
  );
}
