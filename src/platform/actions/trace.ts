import { isRunRead } from './catalog/reads.js';
import { DASHBOARD_API } from './catalog/chat/dashboard-api.js';
import type { ActionCall } from './server.js';

// What a run did outside its folder, for its record (agents/run-record.ts):
// told by who does it, ronin, so it's there however the agent asked, also
// from a script whose command says nothing of it. What it was about, never
// what it wrote: the texts stay where they were published.

export interface ActionTrace extends Pick<ActionCall, 'name' | 'outcome' | 'error'> {
  // It only read.
  reads?: true;
  about?: string;
  url?: string;
}

const READS = new Set<string>(['issue.search', 'preview.logs', DASHBOARD_API]);
// An API's call (`github`, `ronin`) reads unless its method says otherwise.
const onlyReads = (name: string, raw: unknown) => (isRunRead(name) || READS.has(name)) && ((raw as { method?: unknown } | null)?.method ?? 'GET') === 'GET';

const MAX_ABOUT = 160;

const line = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return null;

  return text.length > MAX_ABOUT ? `${text.slice(0, MAX_ABOUT - 1)}…` : text;
};

// The input that says it in a line: what's inside a service, a title, a number, a search.
function aboutOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;

  const input = raw as Record<string, unknown>;
  const inService = [input.service, input.command].map(line).filter(Boolean).join(': ');
  if (inService) return line(inService);
  if (Array.isArray(input.services)) return line(input.services.join(', '));
  if (typeof input.number === 'number') return `#${input.number}`;

  return (
    line(input.title) ??
    line(input.item) ??
    line(input.query) ??
    line([input.tool, input.method, input.path].filter((part) => part && part !== 'GET').join(' '))
  );
}

export function traceOf({ name, outcome, error }: ActionCall, raw: unknown, result?: object): ActionTrace {
  const about = aboutOf(raw);
  const url = (result as { url?: unknown } | undefined)?.url;

  return {
    name,
    outcome,
    ...(error ? { error } : {}),
    ...(onlyReads(name, raw) ? { reads: true } : {}),
    ...(about ? { about } : {}),
    ...(typeof url === 'string' && /^https?:\/\//.test(url) ? { url } : {}),
  };
}
