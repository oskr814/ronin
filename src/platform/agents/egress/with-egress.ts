import { agentGatewayOf } from '@platform/claude/claude-tokens.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '../repo-context.js';
import { openGate, type Gate } from './gate.js';
import { hostsFor, isAllowed } from './hosts.js';
import { noteHost } from './seen.js';

// An agent's process with its way out through ronin, for as long as `run`
// lasts. For now it only takes note: a site that isn't on the repo's list
// goes through and is left written for an admin (seen.ts), so the list is
// complete by the time the others are turned down.

// How many sites of one process are written down: one that goes to
// thousands doesn't fill the table.
const MAX_NOTED = 100;

export interface EgressOf {
  // Null outside a repo: its sites are only in the log.
  repo: Pick<RepoEntry, 'productRepo' | 'egressHosts'> | null;
  // The agent and its account, for its model's address.
  kind: string;
  account: string;
  label: string;
}

export async function withEgress<T>(of: EgressOf, run: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const { repo, label } = of;
  const writes: Array<Promise<void>> = [];
  let gate: Gate;
  try {
    const gateway = await agentGatewayOf(of.kind, of.account);
    const allowed = hostsFor(of.kind, repo?.egressHosts, gateway?.baseUrl ?? null);
    let noted = 0;
    gate = await openGate((host) => {
      if (isAllowed(host, allowed) || ++noted > MAX_NOTED) return;

      log.info(`[${label}] salida a ${host}, que no está entre los sitios permitidos del repositorio`);
      if (repo)
        writes.push(
          Promise.resolve()
            .then(() => noteHost(getDb(), repo.productRepo, host, label))
            .catch((error) => log.error(`[${label}] no se pudo anotar la salida a ${host}`, error)),
        );
    });
  } catch (error) {
    // Nothing is turned down yet: without it, the agent goes out as before.
    log.error(`[${label}] no se pudo abrir la salida del agente`, error);
    return run({});
  }

  try {
    return await run(gate.env);
  } finally {
    await gate.close();
    await Promise.all(writes);
  }
}
