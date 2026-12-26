import { sql, type Kysely } from 'kysely';

// The sites a repo's agents went out to that aren't on its list
// (platform/agents/egress/): how many of their processes did, and the last one.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('egress_hosts')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('host', 'text', (c) => c.notNull())
    .addColumn('runs', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('last_label', 'text', (c) => c.notNull())
    .addColumn('last_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('egress_hosts_pkey', ['repo', 'host'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('egress_hosts').execute();
}
