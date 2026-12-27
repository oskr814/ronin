import type { ReactNode } from 'react';
import { ago, useNow } from '@ui/time.js';
import { MiniSteps, type StepsAt } from '../Steps.js';

// The list of requests, for the team and for the role Pedidos (#1467): the
// same rows, each side with what its API gives.
export interface RequestLine {
  number: number;
  title: string;
  // It's theirs to answer or decide: marked, and above the rest.
  turn: boolean;
  priority: boolean;
  bug: boolean;
  // What's asked of them, under the title.
  asked?: string | null;
  sub: ReactNode;
  state: ReactNode;
  steps: StepsAt;
  // The cells of `columns`, in their order.
  cells?: ReactNode[];
  at: string;
}
interface Column {
  name: string;
  className: string;
}

export function RequestsTable({ rows, columns = [], open }: { rows: RequestLine[]; columns?: Column[]; open: (n: number) => void }) {
  const now = useNow();

  return (
    <table className="padm-t pd-t">
      <thead>
        <tr>
          <th></th>
          <th>Pedido</th>
          <th className="hide-m">Estado</th>
          {columns.map((c) => (
            <th key={c.name} className={c.className}>
              {c.name}
            </th>
          ))}
          <th className="hide-m hide-n">Último movimiento</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr
            key={r.number}
            className={[r.turn && 'turn', r.priority && 'prio'].filter(Boolean).join(' ') || undefined}
            tabIndex={0}
            onClick={() => open(r.number)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') open(r.number);
            }}
          >
            <td className="pn">P-{r.number}</td>
            <td>
              <span className="tt">{r.title}</span>
              {r.priority && <span className="pd-tag prio">Prioritario</span>}
              {r.bug && <span className="pd-tag">Reporte de error</span>}
              {r.asked && <span className="pd-asked">{r.asked}</span>}
              <small>{r.sub}</small>
              <MiniSteps {...r.steps} />
              {/* On a phone (#1237) the state goes under the title: its own column pushed the page sideways. */}
              <span className="only-m pd-st">{r.state}</span>
            </td>
            <td className="hide-m">{r.state}</td>
            {columns.map((c, i) => (
              <td key={c.name} className={c.className}>
                {r.cells?.[i]}
              </td>
            ))}
            <td className="hide-m hide-n m">{ago(r.at, now)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// What's theirs to do goes above, the one that has waited the most first;
// the rest, in the order they came. The prioritarios still open stay on top (#430).
export function turnFirst<T extends { turn: boolean }>(rows: T[], priority: (r: T) => boolean, at: (r: T) => string): T[] {
  return [...rows].sort(
    (a, b) => Number(priority(b)) - Number(priority(a)) || Number(b.turn) - Number(a.turn) || (a.turn && b.turn ? at(a).localeCompare(at(b)) : 0),
  );
}
