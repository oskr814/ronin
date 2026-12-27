import { agentGatewayOf } from '@platform/claude/claude-tokens.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '../repo-context.js';
import { openGate, type Gate } from './gate.js';
import { gatewayHost, hostsFor, isAllowed } from './hosts.js';
import { noteHost } from './seen.js';

// An agent's process with its way out through ronin, for as long as `run`
// lasts. A site that isn't on the repo's list is left written for an admin
// (seen.ts), and is turned down in a repo that blocks (`egressBlock`): in the
// others it goes through, so the list can be completed before blocking.

// How many sites of one process are written down: one that goes to
// thousands doesn't fill the table.
const MAX_NOTED = 100;

export interface EgressOf {
  // Null outside a repo: its sites are only in the log.
  repo: Pick<RepoEntry, 'productRepo' | 'egressHosts' | 'egressBlock'> | null;
  // The agent and its account, for its model's address.
  kind: string;
  account: string;
  label: string;
}

export async function withEgress<T>(of: EgressOf, run: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const { repo, label } = of;
  const blocks = repo?.egressBlock === true;
  const writes: Array<Promise<void>> = [];
  let gate: Gate;
  try {
    const gateway = await agentGatewayOf(of.kind, of.account);
    const allowed = hostsFor(of.kind, repo?.egressHosts, gateway?.baseUrl ?? null);
    // The ones with their whole name on the list, and the gateway, are a person's choice.
    const named = [...(repo?.egressHosts ?? []), gatewayHost(gateway?.baseUrl ?? null)];
    const limits = { allows: (host: string) => isAllowed(host, allowed), named: (host: string) => named.includes(host) };
    let noted = 0;
    gate = await openGate(
      (host) => {
        if (isAllowed(host, allowed) || ++noted > MAX_NOTED) return;

        log.info(`[${label}] salida ${blocks ? 'bloqueada ' : ''}a ${host}, que no está entre los sitios permitidos del repositorio`);
        if (repo)
          writes.push(
            Promise.resolve()
              .then(() => noteHost(getDb(), repo.productRepo, host, label))
              .catch((error) => log.error(`[${label}] no se pudo anotar la salida a ${host}`, error)),
          );
      },
      blocks ? limits : undefined,
    );
  } catch (error) {
    // Without it nothing would be turned down: the agent doesn't start.
    if (blocks) throw new Error('no se pudo abrir la salida a Internet del agente, y este repositorio bloquea los sitios no permitidos', { cause: error });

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
