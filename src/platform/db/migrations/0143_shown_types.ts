import { sql, type Kysely } from 'kysely';

// How each type of a tracker is listed (#1615). A project keeps which type it
// is, where there are several (JIRA's epics): what was read before doesn't
// say, and is read again. An open issue kept of a repo, how it's listed.
//
// A GitHub issue with sub-issues is an issue from now on. A connection that
// already had one as a project keeps them as projects.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('tracker_projects').addColumn('type', 'text').execute();
  await db.schema.alterTable('repo_issues').addColumn('shown', 'text').execute();
  await sql`update tracker_projects set stale = true where kind = 'epic'`.execute(db);

  await sql`
    update connections c
    set config = c.config || jsonb_build_object('issues',
      coalesce(c.config->'issues', '{}'::jsonb) || jsonb_build_object('types',
        coalesce(c.config->'issues'->'types', '{}'::jsonb) || '{"parent":"project"}'::jsonb))
    where c.integration = 'github'
      and exists (select 1 from tracker_projects p where p.connection_id = c.id and p.kind = 'parent')`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('repo_issues').dropColumn('shown').execute();
  await db.schema.alterTable('tracker_projects').dropColumn('type').execute();
}
