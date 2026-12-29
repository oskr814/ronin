import type { Icon, Tone } from '@apps/dashboard/src/lib/ReviewMark.js';
import type { Snapshot } from '@apps/dashboard/src/api.js';

export type Reviews = NonNullable<Snapshot['reviews']>;
export type AskedReview = Reviews['asked'][number];
export type OwnReview = Reviews['own'][number];
export type RepoReviews = Reviews['repos'][number];

const DAY = 24 * 60 * 60_000;

// «ana», «ana y beto», «ana, beto y carla».
export function names(who: string[]): string {
  return who.length > 1 ? `${who.slice(0, -1).join(', ')} y ${who.at(-1)}` : (who[0] ?? '');
}

const people = (r: OwnReview) => names([...r.who, ...(r.team ? ['un equipo'] : [])]);

// What an approved one still needs before its merge.
const HOLDS: Record<NonNullable<OwnReview['hold']>, string> = {
  conflicts: 'falta resolver los conflictos',
  failed: 'hay checks fallando',
  pending: 'faltan los checks',
  rules: 'las reglas de la rama no dejan mergearlo',
  behind: 'falta poner la rama al día',
};

// Where one's own pull request stands, and the mark it takes.
export const OWN: Record<OwnReview['state'], { icon: Icon; tone: Tone; text: (r: OwnReview) => string }> = {
  changes: {
    icon: 'changes',
    tone: 'crit',
    text: (r) => `${people(r)} ${r.who.length > 1 ? 'solicitaron' : 'solicitó'} cambios${r.moved ? ' · con commits nuevos desde entonces' : ''}`,
  },
  waiting: { icon: 'waiting', tone: 'warn', text: (r) => `espera a ${people(r)}` },
  approved: { icon: 'done', tone: 'ok', text: (r) => (r.who.length ? `con la aprobación de ${people(r)}, falta el merge` : 'aprobado, falta el merge') },
  held: { icon: 'waiting', tone: 'warn', text: (r) => `aprobado, ${HOLDS[r.hold ?? 'rules']}` },
  stale: { icon: 'waiting', tone: 'warn', text: () => 'falta aprobar los commits nuevos' },
  unasked: { icon: 'waiting', tone: 'idle', text: () => 'sin review pedida' },
};

export const askedText = (r: AskedReview) =>
  [
    `de ${r.author}`,
    r.team ? 'se la pidieron a tu equipo' : '',
    r.again ? `te la volvió a pedir${r.moved ? ', con commits nuevos' : ''}` : '',
    `${r.files} ${r.files === 1 ? 'archivo' : 'archivos'}`,
  ]
    .filter(Boolean)
    .join(' · ');

// How many have waited more than a day: «1 lleva más de un día».
export function lateText(asked: AskedReview[], now: number): string {
  const late = asked.filter((r) => now - Date.parse(r.since) > DAY).length;
  if (!late) return '';

  return `${late} ${late === 1 ? 'lleva' : 'llevan'} más de un día.`;
}

export const totalOf = (r: RepoReviews) => r.fresh + r.day + r.old;
