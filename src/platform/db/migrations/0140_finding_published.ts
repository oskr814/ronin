import type { Kysely } from 'kysely';

// A finding sent to its change as a comment on its line: when, by whom and
// the review it went in. It stays as it was here: publishing doesn't resolve it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('pr_findings')
    .addColumn('published_at', 'timestamptz')
    .addColumn('published_by', 'text')
    .addColumn('published_url', 'text')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_findings').dropColumn('published_at').dropColumn('published_by').dropColumn('published_url').execute();
}
