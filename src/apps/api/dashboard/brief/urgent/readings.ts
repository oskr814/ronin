import { MAIN } from '@domains/chat/brief/following.js';
import type { Seen } from '@domains/chat/brief/signals.js';
import type { MainState } from '@platform/integrations/github/main-branch.js';

// What's urgent in what a look reads (#961), without an agent: a main branch
// that just broke, an error that grew at once and reaches many people, an
// alert its team marked as critical. The rest waits for the morning.

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : []);
const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

const DAY = 24 * 60 * 60_000;
const recent = (at: unknown, now: number) => typeof at === 'string' && now - Date.parse(at) < DAY;

// One broken for days isn't news, nor one nobody saw pass.
export function ofMain(repo: string, { branch, state, since, last }: MainState, now: number): { seen: Seen[]; over: boolean } {
  if (state !== 'failing') return { seen: [], over: state === 'passing' };
  if (!since || !recent(since.at, now)) return { seen: [], over: false };
  const then = last && last.sha !== since.sha ? ` Sigue fallando en el último, ${last.sha.slice(0, 7)}.` : '';

  return {
    // tone: keep, the agent reads it.
    seen: [
      { repo, key: MAIN, facts: `Los checks de ${branch} fallan desde el commit ${since.sha.slice(0, 7)} («${text(since.title)}»), y antes pasaban.${then}` },
    ],
    over: false,
  };
}

// In the last hour or two: enough to be many, and much more than what it was.
const MANY = 50;
const VERY_MANY = 200;
const PEOPLE = 10;
const TIMES = 5;

const grew = (perHour: number, before: number) => perHour >= Math.max(before, 1) * TIMES;

// Sentry's unresolved errors, each with its last 24 hours, hour by hour.
export function ofSentry(repo: string, tool: string, json: unknown): Seen[] {
  return listOf(isJson(json) ? json.items : null).flatMap((one) => {
    const hours = isJson(one.stats) && Array.isArray(one.stats['24h']) ? one.stats['24h'].map((h) => Number(Array.isArray(h) ? h[1] : 0) || 0) : [];
    if (hours.length < 3) return [];

    // The hour under way is only begun: with the one before.
    const last = hours.slice(-2).reduce((a, b) => a + b, 0);
    const before = hours.slice(0, -2).reduce((a, b) => a + b, 0) / (hours.length - 2);
    const people = Number(one.userCount) || 0;
    if (!(last >= VERY_MANY || (last >= MANY && people >= PEOPLE)) || !grew(last / 2, before)) return [];

    return [
      {
        repo,
        key: `${tool}:${String(one.id)}`,
        // tone: keep, the agent reads it.
        facts: `En ${tool}, el error ${String(one.id)} («${text(one.title)}») pasó ${last} veces en las últimas dos horas; antes, unas ${Math.round(before)} por hora.${people ? ` Afectó a ${people} personas.` : ''}`,
      },
    ];
  });
}

// Tsuga's errors of the last hour, against those of the day.
export function ofTsuga(repo: string, tool: string, hour: unknown, day: unknown): Seen[] {
  const whole = new Map(listOf(day).map((one) => [String(one.id), Number(one.times) || 0]));

  return listOf(hour).flatMap((one) => {
    const times = Number(one.times) || 0;
    const before = Math.max((whole.get(String(one.id)) ?? times) - times, 0) / 23;
    if (times < VERY_MANY || !grew(times, before)) return [];

    return [
      {
        repo,
        key: `${tool}:${String(one.id)}`,
        // tone: keep, the agent reads it.
        facts: `En ${tool}, el error ${String(one.id)} («${text(one.title)}») pasó ${times} veces en la última hora; antes, unas ${Math.round(before)} por hora.`,
      },
    ];
  });
}

const CRITICAL = new Set(['critical', 'crit', 'critica', 'crítica', 'critico', 'crítico', 'p1', 'sev1', 'page', 'urgent', 'urgente', 'disaster']);

// Grafana's alerts that fire, with the severity its team gave them: without one, they wait.
export function ofGrafana(repo: string, tool: string, json: unknown, now: number): Seen[] {
  return listOf(json).flatMap((rule) => {
    const labels = isJson(rule.labels) ? rule.labels : {};
    const since = listOf(rule.active)
      .map((one) => one.since)
      .filter((at) => typeof at === 'string')
      .sort()[0];
    const severity = [labels.severity, labels.priority].find((one) => CRITICAL.has(text(one).toLowerCase()));
    if (rule.state !== 'firing' || !severity || !recent(since, now)) return [];

    return [
      {
        repo,
        key: `${tool}:${String(rule.uid)}`,
        // tone: keep, the agent reads it.
        facts: `En ${tool}, la alerta «${text(rule.name)}» (${text(severity)}) está activa desde ${String(since)}.`,
      },
    ];
  });
}
