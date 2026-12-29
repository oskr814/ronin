import { type Kysely, sql } from 'kysely';

// The shared copy of an app's base data (#1586): the commit of the main
// branch it was made at, and how the last try went.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('base_data')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('app', 'text', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull())
    // The last try's; the copy's own are below, and stay when a later try fails.
    .addColumn('tried_sha', 'text')
    .addColumn('error', 'text')
    .addColumn('steps', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('requested_by', 'text')
    .addColumn('started_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('finished_at', 'timestamptz')
    .addColumn('sha', 'text')
    .addColumn('copied_at', 'timestamptz')
    .addPrimaryKeyConstraint('base_data_pkey', ['repo', 'app'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('base_data').execute();
}
