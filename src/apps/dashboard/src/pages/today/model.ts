import type { Snapshot, Today } from '@apps/dashboard/src/api.js';
import { DAY_MS } from '@apps/dashboard/src/lib/format.js';
import { attention as attentionOf } from '@ui/attention.js';

export type Cycle = Today['cycles'][number];
export type Item = Snapshot['items'][number];

// Read again this often while Hoy is open, as often as the shell reads the snapshot.
export const EVERY_MS = 5000;

export const cycleName = (c: { name?: string; number: number }) => c.name || `Ciclo ${c.number}`;
export const dayMonth = (iso: string) => new Date(iso).toLocaleDateString('es', { day: 'numeric', month: 'short' }).replace('.', '');
// A cycle ends at midnight: its last day is the one before.
export const endDay = (iso: string) => dayMonth(new Date(Date.parse(iso) - 1).toISOString());

// The cycle's issues by where they stand: ronin's by what GitHub says of
// them, the team's by their Linear state (domains/items/linear.ts).
export const BUCKETS: Array<[string, string, string]> = [
  ['done', 'hechos', 'var(--ok)'],
  ['ronin', 'en curso', 'var(--run)'],
  ['review', 'en review', 'var(--warn)'],
  ['blocked', 'esperan a alguien', 'var(--crit)'],
  ['started', 'en curso, del equipo', 'var(--lin)'],
  ['todo', 'sin empezar', 'var(--faint)'],
];

export function niceMax(v: number) {
  const step = v <= 10 ? 2 : v <= 50 ? 10 : v <= 100 ? 20 : 50;
  return Math.max(step, Math.ceil(v / step) * step);
}

// Issues in the cycle against issues done, day by day (Linear's history),
// over the whole cycle so what's left to go shows as room.
export const BURN = { W: 400, H: 180, l: 28, r: 96, t: 10, b: 20 };
export function burnGeometry(c: Cycle) {
  const total = Math.max(1, Math.round((Date.parse(c.endsAt) - Date.parse(c.startsAt)) / DAY_MS));
  const max = niceMax(Math.max(...c.scopeHistory, 1));
  const x = (d: number) => BURN.l + (d / total) * (BURN.W - BURN.l - BURN.r);
  const y = (v: number) => BURN.t + (1 - v / max) * (BURN.H - BURN.t - BURN.b);
  return { total, max, x, y };
}

// What waits on a person (ui/attention.ts), on Hoy's snapshot.
// and the reviews asked of the person. An agent's pull request is there only once: one
// whose review was asked of the person goes with those, and one that waits for someone else, with
// their own (OwnCard).
export function attention(snap: Snapshot, now: number) {
  const all = attentionOf(snap, now);
  const asked = snap.reviews?.asked ?? [];
  const elsewhere = new Set([...asked, ...(snap.reviews?.own ?? []).filter((r) => r.state === 'waiting' || r.state === 'changes')].map((r) => r.id));

  return { ...all, asked, review: all.review.filter((i) => !elsewhere.has(changeId(i))) };
}

const changeId = (i: Item) => `${i.repo}#${i.pr?.number}`;

// Their own pull requests but the ones the card above already has.
export function ownReviews(snap: Snapshot, a: Attention) {
  const above = new Set([...a.review, ...a.failing].map(changeId));

  return (snap.reviews?.own ?? []).filter((r) => !above.has(r.id));
}

export type Attention = ReturnType<typeof attention>;
