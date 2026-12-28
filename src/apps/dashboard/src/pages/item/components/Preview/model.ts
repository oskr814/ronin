import type { ItemView } from '@apps/dashboard/src/shell/hooks.js';

// Where a preview's time went (PreviewTimings, §12), as the Preview tab
// lists it under «Tiempos».

export type PreviewDetail = NonNullable<NonNullable<ItemView['detail']['data']>['preview']>;
export type Timings = NonNullable<PreviewDetail['timings']>;

export interface TimingRow {
  key: string;
  label: string;
  ms?: number;
  // ok: ran; crit: failed; pending: didn't run.
  state: 'ok' | 'crit' | 'pending';
  note?: string;
}

// "850 ms", "12 s", "2 min 45 s", "1 h 3 min".
export function elapsed(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;

  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;

  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;

  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}

export const KIND: Record<Timings['kind'], string> = { start: 'al levantarla', resume: 'al reanudarla', update: 'al actualizarla' };

const FROM_START = 'desde el inicio';

// What the phases took, in the order they happen: the manifest's steps,
// the URL, then the data. The URL and the data count from the start; the
// rest, each its own time.
export function timingRows(t: Timings): TimingRow[] {
  const steps = t.steps.map((s, i): TimingRow => {
    const label = s.step === 'baseUrl' ? 'La aplicación responde' : s.step;
    if (s.outcome === 'skipped') return { key: `step-${i}`, label, state: 'pending', note: 'no corrió' };

    return { key: `step-${i}`, label, ms: s.ms, state: s.outcome === 'failed' ? 'crit' : 'ok', ...(s.outcome === 'failed' ? { note: 'falló' } : {}) };
  });
  const phases: Array<[keyof Timings, string, string?]> = [
    ['checkMs', 'Comprobación'],
    ['urlMs', 'URL lista', FROM_START],
    ['seedCatalogMs', 'Catálogo de seeds'],
    ['dataScriptMs', 'Script de datos'],
    ['dataDeltaMs', 'Revisión de los commits nuevos'],
    ['dataAgentMs', 'Preparación de los datos'],
    ['dataMs', 'Datos listos', FROM_START],
  ];
  const rest = phases.flatMap(([key, label, note]): TimingRow[] => {
    const ms = t[key];
    return typeof ms === 'number' ? [{ key, label, ms, state: 'ok', ...(note ? { note } : {}) }] : [];
  });

  return [...steps, ...rest];
}

// How long it took in all: until the data, or until the URL without it.
export const totalOf = (t: Timings): number | undefined => t.dataMs ?? t.urlMs;

// A preview is to be ready before this (#1566).
const SLOW_MS = 3 * 60_000;

// The phase that took the most, of a preview that took too long.
export function slowest(t: Timings): TimingRow | undefined {
  if ((totalOf(t) ?? 0) <= SLOW_MS) return undefined;

  return timingRows(t)
    .filter((r) => r.ms !== undefined && r.note !== FROM_START)
    .sort((a, b) => b.ms! - a.ms!)[0];
}

export type Crash = NonNullable<PreviewDetail['crashed']>[number];

// A service that went down since the preview came up, and what ronin did.
export function crashText(c: Crash): string {
  const why = c.oom
    ? ' por falta de memoria'
    : c.heap
      ? ' porque Node se quedó sin memoria (`heap out of memory`)'
      : c.exitCode === null
        ? ''
        : ` con el código ${c.exitCode}`;

  return c.again
    ? `El servicio \`${c.service}\` se cayó${why}, y se volvió a caer después de arrancarlo otra vez.`
    : `El servicio \`${c.service}\` se cayó${why}, y se volvió a arrancar.`;
}
