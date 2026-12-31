import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { localDay, logsDir } from './agents/run-files.js';

// How late ronin would hear of what changes on GitHub without webhooks
// (#1476): what the periodic queries (apps/api/jobs/watch/) see, also what a
// delivery had already brought. A file of its own, because those run in the
// server or the runner, whose output isn't in the tick log.

// `pull`: one of the model's pull requests changed (a review, a comment, a
// merge). `checks`: all of its checks ended. `opened`: someone else opened one.
export type WatchedMove = 'pull' | 'checks' | 'opened';

export type WatchLine =
  // `lateMs`: since it happened on GitHub. `delivered`: a webhook came first.
  // `viewed`: with the repository or the pull request open in a dashboard.
  | { kind: 'seen'; repo: string; what: WatchedMove; lateMs: number; delivered: boolean; viewed: boolean }
  // A tick of the repository, asked for or, if a webhook came first, not.
  | { kind: 'tick'; repo: string; delivered: boolean }
  // How long a repository's tick, or the run of what moved, waited for its
  // turn. Without `job`, from before there were both: a tick.
  | { kind: 'started'; job?: 'tick' | 'event'; repo: string; waitMs: number }
  // What a whole hour spent.
  | { kind: 'calls'; integration: string; calls: number; unchanged: number };

export const watchPath = (day: string) => join(logsDir(), 'watch', `${day}.jsonl`);

// Never throws: what can't be measured must not stop the queries.
export function writeWatch(line: WatchLine, now = new Date()): void {
  try {
    mkdirSync(join(logsDir(), 'watch'), { recursive: true });
    appendFileSync(watchPath(localDay(now)), `${JSON.stringify({ ts: now.toISOString(), ...line })}\n`);
  } catch {
    // One less to count.
  }
}

export function watchLinesOf(text: string): WatchLine[] {
  return text.split('\n').flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as WatchLine];
    } catch {
      // Half a line.
      return [];
    }
  });
}

export interface Lateness {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export interface MoveSummary extends Lateness {
  what: WatchedMove;
  viewed: boolean;
  delivered: number;
}

export interface WatchSummary {
  moves: MoveSummary[];
  ticks: { asked: number; silenced: number };
  wait: Lateness | null;
  // The same, of the runs of what moved.
  runWait: Lateness | null;
  // Per hour, on average, of the hours with calls.
  calls: Array<{ integration: string; hours: number; calls: number; unchanged: number }>;
}

function latenessOf(values: number[]): Lateness | null {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.ceil(p * sorted.length) - 1];

  return { count: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] };
}

const MOVES: WatchedMove[] = ['pull', 'checks', 'opened'];

export function summarizeWatch(lines: WatchLine[]): WatchSummary {
  const of = <K extends WatchLine['kind']>(kind: K) => lines.filter((l): l is Extract<WatchLine, { kind: K }> => l.kind === kind);
  const [seen, ticks, waits, calls] = [of('seen'), of('tick'), of('started'), of('calls')];

  const moves = MOVES.flatMap((what) =>
    [false, true].flatMap((viewed) => {
      const mine = seen.filter((l) => l.what === what && l.viewed === viewed);
      const late = latenessOf(mine.map((l) => l.lateMs));

      return late ? [{ what, viewed, delivered: mine.filter((l) => l.delivered).length, ...late }] : [];
    }),
  );
  const silenced = ticks.filter((l) => l.delivered).length;

  return {
    moves,
    ticks: { asked: ticks.length - silenced, silenced },
    wait: latenessOf(waits.filter((l) => l.job !== 'event').map((l) => l.waitMs)),
    runWait: latenessOf(waits.filter((l) => l.job === 'event').map((l) => l.waitMs)),
    calls: [...new Set(calls.map((l) => l.integration))].sort().map((integration) => {
      const mine = calls.filter((l) => l.integration === integration);
      const each = (f: (l: (typeof mine)[number]) => number) => mine.reduce((n, l) => n + f(l), 0) / mine.length;

      return { integration, hours: mine.length, calls: each((l) => l.calls), unchanged: each((l) => l.unchanged) };
    }),
  };
}
