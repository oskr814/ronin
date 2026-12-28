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

// Where one's own pull request stands, and the dot it takes.
export const OWN: Record<OwnReview['state'], { dot: string; text: (r: OwnReview) => string }> = {
  changes: { dot: 'crit', text: (r) => `${people(r)} ${r.who.length > 1 ? 'solicitaron' : 'solicitó'} cambios` },
  waiting: { dot: 'warn', text: (r) => `espera a ${people(r)}` },
  approved: { dot: 'ok', text: (r) => (r.who.length ? `con la aprobación de ${people(r)}, falta el merge` : 'aprobado, falta el merge') },
  stale: { dot: 'warn', text: () => 'falta aprobar los commits nuevos' },
  unasked: { dot: '', text: () => 'sin review pedida' },
};

export const askedText = (r: AskedReview) =>
  [`de ${r.author}`, r.again ? 'te la volvió a pedir' : '', `${r.files} ${r.files === 1 ? 'archivo' : 'archivos'}`].filter(Boolean).join(' · ');

// How many have waited more than a day: «1 lleva más de un día».
export function lateText(asked: AskedReview[], now: number): string {
  const late = asked.filter((r) => now - Date.parse(r.since) > DAY).length;
  if (!late) return '';

  return `${late} ${late === 1 ? 'lleva' : 'llevan'} más de un día.`;
}

export const totalOf = (r: RepoReviews) => r.fresh + r.day + r.old;
