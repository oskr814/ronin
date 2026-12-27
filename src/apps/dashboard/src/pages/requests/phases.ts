import type { StepsAt } from './components/Steps.js';

// The four phases of a request (#1467), the same for the team and for who
// asked: what's wanted, whether it's done and how, doing it, and having it.

export interface Phased {
  status: string;
  // It's theirs to do, whoever looks at it: the only amber.
  turn: boolean;
  // How far it is with the team, as the model has it.
  advance: { state: 'working' | 'review' | 'merged' | 'live' | 'ended' } | null;
  // Only the team's: its pull request, that it's done without a spec, and
  // that something runs on it now.
  pr?: number | null | undefined;
  direct?: unknown;
  running?: boolean;
}

const LABELS = ['Definición', 'Decisión', 'Desarrollo', 'Publicado'];
const ADVANCED = { working: 2, review: 2, merged: 3, live: 4, ended: 4 };
const DEFINING = ['thinking', 'minor', 'reproducing'];
const AT: Record<string, number> = { 'awaiting-dev': 1, big: 1, declined: 1, approved: 2, fixing: 2, done: 4, resolved: 4 };

export function phaseOf(r: Phased): StepsAt {
  const labels = [...LABELS];
  if (r.status === 'declined' || r.status === 'cancelled') {
    const cur = r.status === 'declined' ? 1 : 0;
    labels[cur] = r.status === 'declined' ? 'No se hará' : 'Cancelado';

    return { cur, tone: r.status === 'declined' ? 'crit' : 'idle', labels };
  }

  const taken = r.status === 'big' && (Boolean(r.pr) || Boolean(r.direct));
  const cur = r.advance ? ADVANCED[r.advance.state] : taken ? 2 : (AT[r.status] ?? 0);
  // Over, and nothing says when it's in the application.
  if (cur === 4 && r.advance?.state !== 'live') labels[3] = r.status === 'resolved' ? 'Resuelto' : 'Listo';

  const going = cur === 2 || DEFINING.includes(r.status);

  return { cur, tone: r.turn ? 'warn' : going ? 'run' : 'idle', labels, busy: !r.turn && (Boolean(r.running) || r.advance?.state === 'working') };
}
