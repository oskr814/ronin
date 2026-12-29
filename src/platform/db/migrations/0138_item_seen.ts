import type { Kysely } from 'kysely';

// Up to when each person saw what the agents finished on an item: what ends
// after it is news on its row of the sidebar.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('item_seen')
    // Who saw it: the login of the dashboard's session.
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('item', 'text', (c) => c.notNull())
    .addColumn('seen_at', 'timestamptz', (c) => c.notNull())
    .addPrimaryKeyConstraint('item_seen_pkey', ['login', 'item'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('item_seen').execute();
}
