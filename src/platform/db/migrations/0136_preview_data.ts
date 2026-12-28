import { sql, type Kysely } from 'kysely';

// The SQL of the data of a pull request's preview (#1586): bringing it up
// from scratch runs it again, without an agent. Gone once the pull request
// is merged or closed.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('preview_data')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('app', 'text', (c) => c.notNull())
    // What it was written for: a hash of the testing steps, and what was asked.
    .addColumn('steps_hash', 'text', (c) => c.notNull())
    .addColumn('instruction', 'text')
    .addColumn('entries', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('data', 'jsonb', (c) => c.notNull())
    .addColumn('changed_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('preview_data_pkey', ['repo', 'pr', 'app'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('preview_data').execute();
}
