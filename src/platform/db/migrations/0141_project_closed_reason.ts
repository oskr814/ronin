import { sql, type Kysely } from 'kysely';

// How a tracker's project was closed (#1617): completed, or discarded. What
// was read before doesn't say, and one JIRA has as discarded could be kept as
// open: all of them are read again.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('tracker_projects').addColumn('closed_reason', 'text').execute();
  await sql`update tracker_projects set stale = true`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('tracker_projects').dropColumn('closed_reason').execute();
}
