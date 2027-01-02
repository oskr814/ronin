import type { Kysely } from 'kysely';

// Who may ask a tool (#1670): the whole workspace, or each one only what its
// repositories have of it. Those connected before keep what they had.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('workspace_tools')
    .addColumn('access', 'text', (c) => c.notNull().defaultTo('repos'))
    .execute();
  await db.schema
    .alterTable('workspace_tools')
    .alterColumn('access', (c) => c.setDefault('workspace'))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('workspace_tools').dropColumn('access').execute();
}
