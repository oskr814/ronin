import type { Kysely } from 'kysely';

// Which process answers what was asked from the tablero (#1585): one whose
// process is gone is closed, instead of staying under way forever.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('commands')
    .addColumn('worker_host', 'text')
    .addColumn('worker_pid', 'integer')
    .addColumn('worker_mark', 'text')
    .addColumn('worker_seen_at', 'timestamptz')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('commands').dropColumn('worker_host').dropColumn('worker_pid').dropColumn('worker_mark').dropColumn('worker_seen_at').execute();
}
