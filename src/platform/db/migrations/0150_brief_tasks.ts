import { sql, type Kysely } from 'kysely';

// What a person asks for at its hour (#961), answered in the conversation of
// their brief; and each time it ran.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('brief_tasks')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('ask', 'text', (c) => c.notNull())
    // 1, Monday, to 7; and HH:MM in the team's time zone.
    .addColumn('days', sql`integer[]`, (c) => c.notNull())
    .addColumn('at', 'text', (c) => c.notNull())
    // Null: every repository of the workspace the person acts in.
    .addColumn('repo', 'text')
    .addColumn('proposes', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('tell', 'text', (c) => c.notNull().defaultTo('found'))
    .addColumn('mail', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('enabled', 'boolean', (c) => c.notNull().defaultTo(true))
    // The last day it was due.
    .addColumn('last_day', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('brief_tasks_person').on('brief_tasks').columns(['workspace_id', 'login']).execute();

  await db.schema
    .createTable('brief_task_runs')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('task_id', 'uuid', (c) => c.notNull().references('brief_tasks.id').onDelete('cascade'))
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('queued'))
    .addColumn('summary', 'text')
    // Its answer in the conversation.
    .addColumn('message_n', 'integer')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('started_at', 'timestamptz')
    .addColumn('ended_at', 'timestamptz')
    .execute();
  await db.schema.createIndex('brief_task_runs_task').on('brief_task_runs').columns(['task_id', 'created_at']).execute();
  // One at a time of each.
  await sql`create unique index brief_task_runs_open on brief_task_runs (task_id) where status in ('queued', 'running')`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('brief_task_runs').execute();
  await db.schema.dropTable('brief_tasks').execute();
}
