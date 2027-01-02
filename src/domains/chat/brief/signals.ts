import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';

// What's urgent in a workspace (#961), as the looks without an agent see it
// (apps/api/dashboard/brief/urgent/). One is open while it goes on, and each
// person is told of it once.

export interface Seen {
  repo: string;
  // What it is: the same thing seen again is the same one.
  key: string;
  // What's known of it, for the agent to start from.
  facts: string;
}

export interface UrgentSignal extends Seen {
  id: string;
  openedAt: string;
}

// Not seen for this long, it's over: the next time is another one.
const OVER = sql<Date>`now() - interval '12 hours'`;

// What a look saw, and the keys it knows are over.
export async function keepSignals(db: Db, workspaceId: string, seen: readonly Seen[], over: ReadonlyArray<Pick<Seen, 'repo' | 'key'>>): Promise<void> {
  await db
    .updateTable('urgent_signals')
    .set({ ended_at: sql<string>`now()` })
    .where('workspace_id', '=', workspaceId)
    .where('ended_at', 'is', null)
    .where('seen_at', '<', OVER)
    .execute();
  for (const { repo, key } of over)
    await db
      .updateTable('urgent_signals')
      .set({ ended_at: sql<string>`now()` })
      .where('workspace_id', '=', workspaceId)
      .where('repo', '=', repo)
      .where('key', '=', key)
      .where('ended_at', 'is', null)
      .execute();
  for (const { repo, key, facts } of seen)
    await db
      .insertInto('urgent_signals')
      .values({ workspace_id: workspaceId, repo, key, facts })
      .onConflict((oc) =>
        oc
          .columns(['workspace_id', 'repo', 'key'])
          .where('ended_at', 'is', null)
          .doUpdateSet({ facts, seen_at: sql<string>`now()` }),
      )
      .execute();
}

// Open in those repositories, and not told to them. What was seen before
// `after` was there for their brief to tell.
export async function untold(db: Db, workspaceId: string, login: string, repos: readonly string[], after: Date | null): Promise<UrgentSignal[]> {
  if (!repos.length) return [];
  const rows = await db
    .selectFrom('urgent_signals as s')
    .leftJoin('urgent_notices as n', (join) => join.onRef('n.signal_id', '=', 's.id').on('n.login', '=', login))
    .select(['s.id', 's.repo', 's.key', 's.facts', 's.opened_at'])
    .where('s.workspace_id', '=', workspaceId)
    .where('s.repo', 'in', [...repos])
    .where('s.ended_at', 'is', null)
    .where('n.login', 'is', null)
    .$if(after !== null, (q) => q.where('s.opened_at', '>', after!))
    .orderBy('s.opened_at')
    .execute();

  return rows.map((row) => ({ id: row.id, repo: row.repo, key: row.key, facts: row.facts, openedAt: row.opened_at.toISOString() }));
}

export async function noteNotices(db: Db, login: string, signals: readonly string[]): Promise<void> {
  if (!signals.length) return;
  await db
    .insertInto('urgent_notices')
    .values(signals.map((signal_id) => ({ signal_id, login })))
    .onConflict((oc) => oc.columns(['signal_id', 'login']).doNothing())
    .execute();
}

// How many times they were told something in the last 12 hours: what was told together counts once.
export async function toldLately(db: Db, workspaceId: string, login: string): Promise<number> {
  const row = await db
    .selectFrom('urgent_notices as n')
    .innerJoin('urgent_signals as s', 's.id', 'n.signal_id')
    .select((eb) => eb.fn.count<string>('n.at').distinct().as('times'))
    .where('s.workspace_id', '=', workspaceId)
    .where('n.login', '=', login)
    .where('n.at', '>', OVER)
    .executeTakeFirstOrThrow();

  return Number(row.times);
}
