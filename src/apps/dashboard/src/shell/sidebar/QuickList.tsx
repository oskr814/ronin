import type { ReactNode } from 'react';
import { RailButton } from './RailButton.js';

// Where the sidebar goes, for whoever looks: each API says what there is,
// and the entries are those (the team's, Quick.tsx; the role Pedidos's,
// pages/my-requests/components/Side.tsx).
export interface QuickEntry {
  name: string;
  icon: ReactNode;
  // How the button is found on the page.
  data?: Record<`data-${string}`, string>;
  on: boolean;
  go(): void;
  count?: ReactNode;
  // Something there is theirs to do, in words: a dot by the count, which
  // always counts the same.
  turn?: string | null;
  // One of the two filters of the team's list: the rail shows only the pages.
  filters?: true;
}

export const REQUESTS_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3" />
  </svg>
);

export const TurnDot = ({ says }: { says: string }) => <span className="turn-dot" role="img" aria-label={says} title={says} />;

export function QuickList({ entries }: { entries: QuickEntry[] }) {
  return (
    <div className="quick" id="quick">
      {entries.map((entry) => (
        <button key={entry.name} {...entry.data} aria-pressed={entry.on} onClick={entry.go}>
          {entry.icon}
          {entry.name}
          {entry.turn && <TurnDot says={entry.turn} />}
          {entry.count !== undefined && <span className="c">{entry.count}</span>}
        </button>
      ))}
    </div>
  );
}

// The same ones in the folded sidebar (#1077).
export function QuickRail({ entries }: { entries: QuickEntry[] }) {
  return entries
    .filter((entry) => !entry.filters)
    .map((entry) => (
      <RailButton
        key={entry.name}
        name={`${entry.name}${entry.count ? ` (${entry.count})` : ''}${entry.turn ? `: ${entry.turn}` : ''}`}
        on={entry.on}
        go={entry.go}
      >
        {entry.icon}
        {entry.turn && <span className="turn-dot" />}
      </RailButton>
    ));
}
