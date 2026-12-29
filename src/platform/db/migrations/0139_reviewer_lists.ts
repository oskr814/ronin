import { sql, type Kysely } from 'kysely';

// Whom a review can be asked of in each repo: the people of its team, the
// first ones of the repository and its teams. They change every few months,
// so they're kept and read again once a day.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('reviewer_lists')
    .addColumn('repo', 'text', (c) => c.notNull())
    // members | people | teams
    .addColumn('kind', 'text', (c) => c.notNull())
    // The team, in members.
    .addColumn('name', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('list', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('read_at', 'timestamptz', (c) => c.notNull())
    .addPrimaryKeyConstraint('reviewer_lists_pkey', ['repo', 'kind', 'name'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('reviewer_lists').execute();
}
