import { sql, type Kysely } from 'kysely';

// The optional tools of a workspace (#1670, platform/tools/): a service its
// agents read through ronin, with its credential sealed under
// RONIN_CONNECTIONS_KEY; which of its repositories use it, each with its
// resource there (a Sentry project, a Jenkins job), and what was asked of it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('workspace_tools')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('kind', 'text', (c) => c.notNull())
    // How the agent names it: «sentry», or its name's.
    .addColumn('slug', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('base_url', 'text', (c) => c.notNull())
    .addColumn('auth', 'jsonb', (c) => c.notNull())
    .addColumn('credential_sealed', 'text', (c) => c.notNull())
    // Of any other API: what it's for and the paths that may be read.
    .addColumn('purpose', 'text')
    .addColumn('paths', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('paused_at', 'timestamptz')
    // It turned the credential down, since when.
    .addColumn('refused_at', 'timestamptz')
    .addColumn('created_by', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('workspace_tools_slug', ['workspace_id', 'slug'])
    .execute();

  await db.schema
    .createTable('workspace_tool_repos')
    .addColumn('tool_id', 'uuid', (c) => c.notNull().references('workspace_tools.id').onDelete('cascade'))
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('resource', 'text', (c) => c.notNull().defaultTo(''))
    .addPrimaryKeyConstraint('workspace_tool_repos_pkey', ['tool_id', 'repo'])
    .execute();

  await db.schema
    .createTable('workspace_tool_uses')
    .addColumn('id', 'bigint', (c) => c.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('tool_id', 'uuid', (c) => c.notNull().references('workspace_tools.id').onDelete('cascade'))
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('repo', 'text', (c) => c.notNull())
    // Who asked in the chat; null, a run.
    .addColumn('login', 'text')
    .addColumn('item', 'text')
    .addColumn('path', 'text', (c) => c.notNull())
    .addColumn('error', 'text')
    .execute();
  await db.schema.createIndex('workspace_tool_uses_tool').on('workspace_tool_uses').columns(['tool_id', 'at']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('workspace_tool_uses').execute();
  await db.schema.dropTable('workspace_tool_repos').execute();
  await db.schema.dropTable('workspace_tools').execute();
}
