import { ActionRefused } from '../actions/refused.js';

// The times an agent writes (#1671): `now-6h`, or its milliseconds.

const SECONDS: Record<string, number> = { s: 1, m: 60, h: 3_600, d: 86_400, w: 604_800, M: 2_592_000, y: 31_536_000 };

export function momentOf(query: URLSearchParams, key: string, otherwise: string): string {
  const given = query.get(key) ?? otherwise;
  // tone: keep, an answer to the agent.
  if (!/^(now(-\d{1,5}[smhdwMy])?|\d{13})$/.test(given)) throw new ActionRefused(`\`${key}\` va como now-6h, o en milisegundos`);

  return given;
}

export function millisOf(moment: string, now = Date.now()): number {
  if (/^\d+$/.test(moment)) return Number(moment);
  const [, count, unit] = /^now-(\d+)(\w)/.exec(moment) ?? [];

  return now - Number(count ?? 0) * (SECONDS[unit ?? 's'] ?? 0) * 1_000;
}
