import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { fetchTransport, JiraClient } from '@platform/integrations/jira/client.js';
import { openedJira } from '@platform/integrations/jira/credential.js';
import { jiraTeam, jiraTeams, type JiraTeam } from '@platform/integrations/jira/teams.js';
import { openCredential, workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { recordEvent } from '@domains/model/work/events.js';
import { record, SettingsError } from './settings.js';
import { jiraScopeOf, where, type JiraScope } from './jira.js';

// The Atlassian team of a workspace with JIRA, admins only: whose people
// Perfil offers to say who someone is (tracker-people.ts). A project can be
// assigned to anyone of the site; a team is the ones who work here. It's
// optional: without it, or if the token can't read the teams, people are
// found by their name.
//   GET  /api/settings/integrations/jira/teams?workspace=  the site's teams, read when its page is open
//   POST /api/settings/integrations/jira/team?workspace=   { connection, team }: null, none

async function jiraOf(slug: string | null | undefined) {
  const db = getDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });

  const row = await db.selectFrom('workspaces').select('issues_scope').where('id', '=', workspace.id).executeTakeFirstOrThrow();
  const jira = jiraScopeOf(row.issues_scope);
  if (!jira) throw new SettingsError('falta elegir el proyecto de JIRA de este workspace', { status: 409 });

  return { db, workspace, scope: row.issues_scope, jira };
}

async function clientOf(connectionId: string) {
  const row = await getDb()
    .selectFrom('connections')
    .select('credential_sealed')
    .where('id', '=', connectionId)
    .where('integration', '=', 'jira')
    .where('disabled_at', 'is', null)
    .executeTakeFirst();
  const credential = row ? openedJira(openCredential(row.credential_sealed, config.connectionsKey)) : null;
  if (!credential) throw new SettingsError('esa conexión de JIRA no tiene su token', { status: 409 });

  return { client: new JiraClient(fetchTransport(credential)), site: credential.site };
}

export async function jiraTeamsView(slug?: string | null): Promise<JiraTeam[]> {
  const { jira } = await jiraOf(slug);
  const { client, site } = await clientOf(jira.connectionId);

  return jiraTeams(client, site);
}

export async function setJiraTeam(login: string, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const { db, workspace, scope, jira } = await jiraOf(slug);
  if (jira.connectionId !== body.connection) throw new SettingsError('falta elegir el proyecto de JIRA de este workspace', { status: 409 });

  let team: JiraTeam | null = null;
  if (body.team !== null) {
    if (typeof body.team !== 'string' || !body.team) throw new SettingsError('falta el equipo');
    const { client, site } = await clientOf(jira.connectionId);
    team = await jiraTeam(client, site, body.team);
    if (!team) throw new SettingsError('ese equipo no está entre los del sitio', { status: 422 });
  }

  const { team: before, ...rest } = jira;
  const next: JiraScope = { ...rest, ...(team ? { team } : {}) };
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify({ ...scope, jira: next }) })
      .where('id', '=', workspace.id)
      .execute();
    await recordEvent(
      trx,
      { source: 'integrations', connectionId: jira.connectionId },
      { entity: { type: 'workspace', id: workspace.id }, kind: 'workspace.jira_team', payload: { by: login, team: team?.id ?? null } },
    );
  });
  await record({ login, what: `${where(workspace)} · equipo`, from: before?.name ?? 'sin elegir', to: team?.name ?? 'sin elegir' });
}
