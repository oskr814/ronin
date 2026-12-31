import { AsyncLocalStorage } from 'node:async_hooks';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { getCommand, linkCommandRun } from './store.js';

// What was asked from the tablero (#446) and the agent run that answers it:
// the tablero shows the run under the command ("Ver transcripción") instead
// of a card of its own. A run is linked to the commands it has as triggers,
// and to the ones a worker answers (withCommands), however deep it starts.
const store = new AsyncLocalStorage<string[]>();

export function withCommands<T>(ids: Array<string | number>, fn: () => Promise<T>): Promise<T> {
  return ids.length ? store.run([...(store.getStore() ?? []), ...ids.map(String)], fn) : fn();
}

export const currentCommands = (): string[] => store.getStore() ?? [];

// Who asked for them, the first one: a run answers what one person asked, but
// for the mentions it takes together.
export async function askerOf(ids: string[]): Promise<string | null> {
  for (const id of new Set(ids)) {
    const command = await getCommand(getDb(), id).catch((error) => {
      log.error(`no se pudo leer quién pidió el comando ${id}`, error);

      return null;
    });
    if (command) return command.requestedBy;
  }

  return null;
}

// Each keeps all of its runs: a preview takes several, and the one going on is what's watched live.
export async function linkRun(ids: string[], runId: string): Promise<void> {
  const db = getDb();
  for (const id of new Set(ids))
    await linkCommandRun(db, id, runId).catch((error) => log.error(`no se pudo enlazar el comando ${id} con la corrida ${runId}`, error));
}
