import type { Db } from '@platform/db/db.js';

// What a brief follows (#961): what each person asked of theirs, in their
// words, and what of the workspace isn't looked at, the same for everyone.

// The sources that aren't a tool: what waits on someone, and the main branch's checks.
export const WORK = 'work';
export const MAIN = 'main';

export interface BriefRule {
  id: string;
  text: string;
  createdAt: string;
}

// So many that a brief can still keep to them all.
export const MAX_RULES = 20;

export async function rulesOf(db: Db, workspaceId: string, login: string): Promise<BriefRule[]> {
  const rows = await db
    .selectFrom('brief_rules')
    .selectAll()
    .where('workspace_id', '=', workspaceId)
    .where('login', '=', login)
    .orderBy('created_at')
    .orderBy('id')
    .execute();

  return rows.map((row) => ({ id: row.id, text: row.text, createdAt: row.created_at.toISOString() }));
}

export async function addRules(db: Db, workspaceId: string, login: string, texts: readonly string[]): Promise<void> {
  if (!texts.length) return;
  await db
    .insertInto('brief_rules')
    .values(texts.map((text) => ({ workspace_id: workspaceId, login, text })))
    .execute();
}

// Only their own.
export async function removeRules(db: Db, workspaceId: string, login: string, ids: readonly string[]): Promise<number> {
  if (!ids.length) return 0;
  const gone = await db
    .deleteFrom('brief_rules')
    .where('workspace_id', '=', workspaceId)
    .where('login', '=', login)
    .where('id', 'in', [...ids])
    .returning('id')
    .execute();

  return gone.length;
}

// 'work', 'main' or a tool's id.
export async function sourcesOff(db: Db, workspaceId: string): Promise<Set<string>> {
  const rows = await db.selectFrom('brief_sources_off').select('source').where('workspace_id', '=', workspaceId).execute();

  return new Set(rows.map((row) => row.source));
}

export async function switchSource(db: Db, workspaceId: string, source: string, on: boolean, login: string): Promise<void> {
  if (on) await db.deleteFrom('brief_sources_off').where('workspace_id', '=', workspaceId).where('source', '=', source).execute();
  else
    await db
      .insertInto('brief_sources_off')
      .values({ workspace_id: workspaceId, source, login })
      .onConflict((oc) => oc.columns(['workspace_id', 'source']).doNothing())
      .execute();
}
