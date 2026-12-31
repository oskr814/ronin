import { sql, type Kysely } from 'kysely';

// What an agent did outside its folder through ronin, kept past its run's
// file, which goes after two weeks (platform/actions/action-log.ts): who asked
// for it, what it was about and how it ended. Never the text it wrote. What
// the chat asks the page for is in chat_actions.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('agent_actions')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('source', 'text', (c) => c.notNull())
    .addColumn('run_id', 'text')
    // Without a reference: what was done stays when the conversation goes.
    .addColumn('conversation_id', 'uuid')
    .addColumn('issue_number', 'integer')
    .addColumn('pr_number', 'integer')
    .addColumn('work_id', 'bigint')
    .addColumn('asked_by', 'text')
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('outcome', 'text', (c) => c.notNull())
    .addColumn('error', 'text')
    .addColumn('about', 'text')
    .addColumn('url', 'text')
    .execute();
  await db.schema.createIndex('agent_actions_run').on('agent_actions').columns(['run_id', 'at']).execute();
  await db.schema.createIndex('agent_actions_repo').on('agent_actions').columns(['repo', 'at']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('agent_actions').execute();
}
