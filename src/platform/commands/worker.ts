import { hostname } from 'node:os';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { pidAlive, processMark, sameProcess } from '@platform/workers/process.js';

// The process that answers a command (#1585): kept on its row, to tell when
// it's gone. On this machine its pid and mark say it; one of another machine
// can only be told by how long it's been silent, so while it works it says
// it's there every BEAT_MS.

const HOST = hostname();
const BEAT_MS = 60_000;
// Well over a database outage: a worker that couldn't say it's there is still working.
const SILENT_MINUTES = 15;
// One under way without its process is from before it was kept (0144).
const UNKNOWN_HOURS = 24;

export interface CommandWorker {
  worker_host: string | null;
  worker_pid: number | null;
  worker_mark: string | null;
}

export interface OpenCommand extends CommandWorker {
  status: string;
  silent: boolean;
  old: boolean;
}

export const NO_WORKER = { worker_host: null, worker_pid: null, worker_mark: null, worker_seen_at: null };

export const workerColumns = (pid = process.pid) => ({
  worker_host: HOST,
  worker_pid: pid,
  worker_mark: processMark(pid),
  worker_seen_at: sql<string>`now()`,
});

export const silentSince = sql<boolean>`coalesce(worker_seen_at < now() - ${`${SILENT_MINUTES} minutes`}::interval, true)`;
export const oldSince = sql<boolean>`coalesce(started_at < now() - ${`${UNKNOWN_HOURS} hours`}::interval, false)`;

// A mark starts with the machine's boot: the API's and the runner's
// containers share it, and their processes, whatever their hostnames are.
const bootOf = (mark: string | null): string | null => mark?.split(':')[0] || null;

export function workerGone(command: OpenCommand): boolean {
  const { worker_host: host, worker_pid: pid, worker_mark: mark } = command;
  // Waiting without one, it's the next pass's, or in the runner's queue.
  if (pid === null) return command.status === 'running' && command.old;

  const boot = bootOf(mark);
  const here = host === HOST || (boot !== null && boot === bootOf(processMark(process.pid)));
  if (!here) return command.silent;

  return !(mark ? sameProcess(pid, mark) : pidAlive(pid));
}

// This process says it's there, for every command it answers, until it ends.
let beating: NodeJS.Timeout | undefined;
export function keepBeating(db: Db): void {
  if (beating) return;

  beating = setInterval(() => {
    void db
      .updateTable('commands')
      .set({ worker_seen_at: sql<string>`now()` })
      .where('worker_host', '=', HOST)
      .where('worker_pid', '=', process.pid)
      .where('status', 'in', ['queued', 'running'])
      .execute()
      .catch(() => {});
  }, BEAT_MS);
  beating.unref();
}

// The commands a worker's request asks it to answer.
export function commandsIn(request: unknown): string[] {
  const { command, trigger } = (request ?? {}) as { command?: unknown; trigger?: { commands?: unknown } };
  const several = Array.isArray(trigger?.commands) ? trigger.commands : [];

  return [command, ...several].filter((id) => typeof id === 'string' || typeof id === 'number').map(String);
}
