import { sql, type Kysely } from 'kysely';

// The morning's brief of a workspace (#961): each person's own, off until
// they turn it on, in a conversation of theirs; and the issues it proposes,
// which are the workspace's: whoever decides one decides it for everyone.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('briefs')
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('enabled', 'boolean', (c) => c.notNull().defaultTo(false))
    // «Ahora no»: it isn't offered again in Hoy.
    .addColumn('dismissed', 'boolean', (c) => c.notNull().defaultTo(false))
    // HH:MM, in the team's time zone.
    .addColumn('at', 'text', (c) => c.notNull().defaultTo('08:00'))
    .addColumn('conversation_id', 'uuid', (c) => c.references('conversations.id').onDelete('set null'))
    // The last day one was due, and when it was asked for.
    .addColumn('last_day', 'text')
    .addColumn('last_at', 'timestamptz')
    .addPrimaryKeyConstraint('briefs_pkey', ['workspace_id', 'login'])
    .execute();
  await db.schema.createIndex('briefs_conversation').on('briefs').column('conversation_id').execute();

  await db.schema
    .createTable('proposed_issues')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull())
    // In a line, what it's based on: «212 veces desde ayer».
    .addColumn('reason', 'text', (c) => c.notNull())
    .addColumn('type', 'text')
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('open'))
    .addColumn('proposed_by', 'text', (c) => c.notNull())
    .addColumn('decided_by', 'text')
    .addColumn('decided_at', 'timestamptz')
    // The first time it was tried: a retry looks for the one that try may have made.
    .addColumn('tried_at', 'timestamptz')
    .addColumn('issue', 'jsonb')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('proposed_issues_workspace').on('proposed_issues').columns(['workspace_id', 'status']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('proposed_issues').execute();
  await db.schema.dropTable('briefs').execute();
}
