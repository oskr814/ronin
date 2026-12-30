import type { Db } from '@platform/db/db.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { finishCommand, noteWorker } from './store.js';
import { commandsIn } from './worker.js';

// Closing a command when the database is down (#1585): it's tried again for
// about ten minutes, holding the process. Past that, whoever looks for the
// commands without a process closes it (closeGoneCommands).
export const CLOSE_WAITS_MS = [1_000, 2_000, 5_000, 10_000, 30_000, ...Array<number>(18).fill(30_000)];

// Whether it's the database not answering, and not the query: no connection,
// out of resources (a full disk), or shutting down and starting.
export function databaseDown(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (typeof code === 'string' && /^(E[A-Z]|08|53|57)/.test(code)) return true;

  return typeof message === 'string' && /connection (terminated|ended|timeout)|timeout exceeded/i.test(message);
}

export async function closeCommand(db: Db, id: string, outcome: { error?: string } = {}, waits = CLOSE_WAITS_MS): Promise<void> {
  for (let tried = 0; ; tried++) {
    try {
      await finishCommand(db, id, outcome);
      return;
    } catch (error) {
      const wait = waits[tried];
      if (wait === undefined || !databaseDown(error)) throw error;

      if (tried === 0) log.error(`pedido ${id}: la base no responde, se vuelve a intentar cerrarlo`, error);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

// The worker just launched for the commands of its request. Without a pid it
// went to the runner's queue, and the runner notes it. Never fails: the
// worker notes itself when it starts.
export async function noteLaunched(request: unknown, pid: number | undefined): Promise<void> {
  const ids = commandsIn(request);
  if (!pid || !ids.length) return;

  try {
    const db = getDb();
    for (const id of ids) await noteWorker(db, id, pid);
  } catch (error) {
    log.error(`pedido ${ids.join(', ')}: no se pudo guardar qué proceso lo atiende`, error);
  }
}
