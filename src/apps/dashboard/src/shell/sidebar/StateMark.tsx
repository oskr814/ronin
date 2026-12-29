import type { ReactNode } from 'react';
import { hideTip, tip } from '@apps/dashboard/src/lib/tip.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { runKind, RunDot } from '@apps/dashboard/src/lib/runs.js';
import { ago } from '@ui/time.js';
import type { Item } from '../state.js';
import { itemWaits } from './itemText.js';
import { slicesFact } from './SliceMark.js';

// How an item stands, as an icon of its own for each thing it can wait for:
// in the sidebar's rows and in its rail. Pointing at it tells the rest, so
// the rail doesn't have to be unfolded to know.

type Tone = 'crit' | 'warn' | 'ok' | 'run' | 'quiet';
interface State {
  says: string;
  tone: Tone;
  draws: ReactNode;
}

const ring = <circle cx="12" cy="12" r="9" />;
const clock = (
  <>
    {ring}
    <path d="M12 7v5l3 2" />
  </>
);

const STATES = {
  blocked: {
    says: 'Bloqueado: necesita una respuesta',
    tone: 'crit',
    draws: (
      <>
        {ring}
        <path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8M12 16.8h.01" />
      </>
    ),
  },
  failed: {
    says: 'La última corrida falló',
    tone: 'crit',
    draws: (
      <>
        {ring}
        <path d="m9 9 6 6M15 9l-6 6" />
      </>
    ),
  },
  conflicts: { says: 'Tiene conflictos', tone: 'crit', draws: <path d="M12 4 2.8 20h18.4zM12 10v4M12 17h.01" /> },
  review: {
    says: 'Espera review',
    tone: 'warn',
    draws: (
      <>
        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
  },
  changes: { says: 'La review pidió cambios', tone: 'warn', draws: <path d="M4 5h16v11H10l-5 4v-4H4zM8 10.5h8" /> },
  spec: { says: 'Spec en borrador', tone: 'warn', draws: <path d="M6 3h8l4 4v14H6zM9 12h6M9 16h6" /> },
  quota: { says: 'Sin cuota del agente', tone: 'warn', draws: clock },
  approved: {
    says: 'Aprobado: falta el merge',
    tone: 'ok',
    draws: (
      <>
        {ring}
        <path d="m8 12.3 2.8 2.7L16 9.5" />
      </>
    ),
  },
  checks: { says: 'Checks corriendo', tone: 'run', draws: clock },
  draft: { says: 'En borrador', tone: 'quiet', draws: <path d="M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19zM13.5 7l3.5 3.5" /> },
  paused: { says: 'Pausado', tone: 'quiet', draws: <path d="M9 5v14M15 5v14" /> },
  cancelled: { says: 'Corrida cancelada', tone: 'quiet', draws: <path d="M7 7h10v10H7z" /> },
  done: { says: 'Terminó', tone: 'quiet', draws: <path d="m5 12.5 4.5 4.5L19 7" /> },
  going: { says: 'En curso', tone: 'quiet', draws: clock },
  open: { says: 'Abierto', tone: 'quiet', draws: ring },
} satisfies Record<string, State>;

type StateName = keyof typeof STATES;

const OF_STAGE: Record<NonNullable<Item['stage']>, StateName> = {
  conflicts: 'conflicts',
  'checks-failed': 'failed',
  'checks-running': 'checks',
  approved: 'approved',
  changes: 'changes',
  draft: 'draft',
  review: 'review',
};

const OF_RUN: Partial<Record<Item['status'], StateName>> = {
  error: 'failed',
  timeout: 'failed',
  cut: 'failed',
  usage_limit: 'quota',
  cancelled: 'cancelled',
  ok: 'done',
};

// The one that says what comes next, for an item no agent is on.
export function stateOf(item: Item): StateName {
  if (item.paused) return 'paused';
  if (item.status === 'blocked') return 'blocked';
  if (item.spec) return 'spec';
  if (item.stage) return OF_STAGE[item.stage];
  if (item.status !== 'waiting') return OF_RUN[item.status] ?? 'open';

  const last = item.lastRun?.state;

  return last === 'error' || last === 'timeout' ? 'failed' : 'going';
}

function says(item: Item): string {
  if (item.status === 'running') return item.lastRun ? `Trabajando: ${runKind(item.lastRun)}` : 'Trabajando';
  if (item.stage === 'checks-failed' && stateOf(item) === 'failed') return 'Checks fallando';

  return STATES[stateOf(item)].says;
}

const NEWS = { reply: 'Respondió', done: 'Terminó', failed: 'Falló', blocked: 'Bloqueado' } as const;

// How it stands and why: what its pull request waits for says both.
function stands(item: Item): Array<string | undefined> {
  if (item.status === 'running') return [says(item), item.lastRun?.lastStep];

  const waits = itemWaits(item);
  if (waits && item.stage && OF_STAGE[item.stage] === stateOf(item)) return [capital(waits)];

  return [says(item), waits?.startsWith('pausado') ? undefined : waits];
}

function previewSays({ preview }: Item): string | undefined {
  if (!preview || preview.paused) return undefined;

  return preview.preparing ? 'Preview: preparando los datos' : 'Preview lista';
}

// All of it, a line each: its title, how it stands, and what's new.
export function itemDetail(item: Item): string {
  const news = item.news ? `Sin ver: ${NEWS[item.news.kind].toLowerCase()} ${ago(item.news.at)}` : undefined;

  return [item.title, ...stands(item), slicesFact(item), previewSays(item), news].filter(Boolean).join('\n');
}

// Going on, it spins, still when its own page is the one that spins (#519).
export function StateMark({ item, still = false }: { item: Item; still?: boolean }) {
  if (item.status === 'running') return <RunDot state="running" still={still} />;
  const { tone, draws } = STATES[stateOf(item)];

  return (
    <svg className={`st-ic ${tone}`} viewBox="0 0 24 24" role="img" aria-label={says(item)}>
      {draws}
    </svg>
  );
}

// On a row, with its detail when it's pointed at. In the rail, the button has it.
export function TipMark({ item, still }: { item: Item; still?: boolean }) {
  const { onPointerMove, onPointerLeave } = tip(itemDetail(item));

  return (
    <span className="st-mark" onPointerMove={onPointerMove} onPointerLeave={onPointerLeave} onClick={hideTip}>
      <StateMark item={item} still={still} />
    </span>
  );
}

// What the person hasn't seen of it: the word on its line, and the dot.
export const NewsTag = ({ news }: { news: Item['news'] }) => (news ? <span className={`news-tag ${news.kind}`}>{NEWS[news.kind]}</span> : null);

export const NewsDot = ({ news }: { news: Item['news'] }) =>
  news ? <span className="news-dot" role="img" aria-label={`Sin ver: ${NEWS[news.kind].toLowerCase()}`} /> : null;
