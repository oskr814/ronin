import { sql, type Kysely } from 'kysely';

// What the brief follows (#961): each person's own adjustments, asked in the
// chat; what of the workspace isn't looked at, the same for everyone; and what
// was urgent, told once to each person who wants it told.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('briefs')
    .addColumn('urgent', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('mail', 'boolean', (c) => c.notNull().defaultTo(false))
    // The last message of its conversation that was looked at to be mailed.
    .addColumn('mailed_n', 'integer', (c) => c.notNull().defaultTo(0))
    .execute();

  await db.schema
    .createTable('brief_rules')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('text', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('brief_rules_person').on('brief_rules').columns(['workspace_id', 'login']).execute();

  // Everything is looked at but what's here: 'work', 'main' or a tool's id.
  await db.schema
    .createTable('brief_sources_off')
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('source', 'text', (c) => c.notNull())
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('brief_sources_off_pkey', ['workspace_id', 'source'])
    .execute();

  await db.schema
    .createTable('urgent_signals')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('repo', 'text', (c) => c.notNull())
    // What it is, for the same thing not to be another one each time it's looked at.
    .addColumn('key', 'text', (c) => c.notNull())
    .addColumn('facts', 'text', (c) => c.notNull())
    .addColumn('opened_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('seen_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .execute();
  // One open at a time of each thing.
  await sql`create unique index urgent_signals_open on urgent_signals (workspace_id, repo, key) where ended_at is null`.execute(db);

  await db.schema
    .createTable('urgent_notices')
    .addColumn('signal_id', 'uuid', (c) => c.notNull().references('urgent_signals.id').onDelete('cascade'))
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('urgent_notices_pkey', ['signal_id', 'login'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('urgent_notices').execute();
  await db.schema.dropTable('urgent_signals').execute();
  await db.schema.dropTable('brief_sources_off').execute();
  await db.schema.dropTable('brief_rules').execute();
  await db.schema.alterTable('briefs').dropColumn('urgent').dropColumn('mail').dropColumn('mailed_n').execute();
}
