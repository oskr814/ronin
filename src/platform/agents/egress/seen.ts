import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';

// The sites a repo's agents went out to that aren't on its list, for an
// admin to add the ones they need (Ajustes → the repo). They're forgotten
// after a month without going again.

const KEPT = sql<Date>`now() - interval '30 days'`;
const MOST = 50;

export interface SeenHost {
  host: string;
  runs: number;
  lastLabel: string;
  lastAt: string;
}

export async function noteHost(db: Db, repo: string, host: string, label: string): Promise<void> {
  await db.deleteFrom('egress_hosts').where('repo', '=', repo).where('last_at', '<', KEPT).execute();
  await db
    .insertInto('egress_hosts')
    .values({ repo, host, last_label: label })
    .onConflict((oc) => oc.columns(['repo', 'host']).doUpdateSet({ runs: sql`egress_hosts.runs + 1`, last_label: label, last_at: sql`now()` }))
    .execute();
}

// By repo, the ones most runs went to first.
export async function seenHosts(db: Db): Promise<Map<string, SeenHost[]>> {
  const rows = await db
    .selectFrom('egress_hosts')
    .selectAll()
    .where('last_at', '>=', KEPT)
    .orderBy('runs', 'desc')
    .orderBy('last_at', 'desc')
    .orderBy('host')
    .execute();

  const byRepo = new Map<string, SeenHost[]>();
  for (const row of rows) {
    const list = byRepo.get(row.repo) ?? [];
    if (list.length < MOST) list.push({ host: row.host, runs: row.runs, lastLabel: row.last_label, lastAt: new Date(row.last_at).toISOString() });
    byRepo.set(row.repo, list);
  }

  return byRepo;
}
