import { config } from '@platform/config/config.js';
import { Remembered } from '@platform/cache/remembered.js';
import { getDb } from '@platform/db/db.js';
import { isShownAs, shownAs, typeChoicesOf, type ShownAs, type TrackerType } from '@platform/integrations/contract/shown.js';
import { GITHUB_TYPES } from '@platform/integrations/github/types.js';
import { fetchTransport, JiraClient } from '@platform/integrations/jira/client.js';
import { openedJira } from '@platform/integrations/jira/credential.js';
import { JiraIssues } from '@platform/integrations/jira/issues.js';
import { LINEAR_TYPES } from '@platform/integrations/linear/types.js';
import { openCredential, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { workspacesChanged } from '@platform/integrations/registry/workspace-changes.js';
import { notifyChange } from '@platform/events/changes.js';
import { recordEvent } from '@domains/model/work/events.js';
import { jiraScopeOf } from './jira.js';
import { scopeOf as linearScopeOf } from './linear.js';
import { record, SettingsError } from './settings.js';

// How each type of a workspace's tracker is listed (#1615), admins only: as
// an issue, as a project or not at all, of what the type can be
// (contract/shown.ts). It lives in the connection's config (`issues.types`),
// and only what isn't the default.
//   POST /api/settings/integrations/{github,jira,linear}/shown?workspace=  { connection, type, shown }

export type TypedTracker = 'github' | 'jira' | 'linear';

// What Ajustes shows: a row per type.
export interface TypesView {
  connection: string;
  types: Array<{ id: string; name: string; shown: ShownAs; options: readonly ShownAs[] }>;
}

const NAMES: Record<TypedTracker, string> = { github: 'GitHub', jira: 'JIRA', linear: 'Linear' };
const SHOWN_NAMES: Record<ShownAs, string> = { issue: 'Issue', project: 'Proyecto', hidden: 'No se muestra' };

// JIRA's, read every ten minutes at most: the other two have theirs written.
const reads = new Remembered<TrackerType[]>(10 * 60_000);

interface Scope {
  connectionId: string;
  // JIRA's project.
  project?: string;
}

type Workspace = NonNullable<Awaited<ReturnType<typeof workspaceBySlug>>>;

async function connectionRow(db: Querier, tracker: TypedTracker, id: string) {
  return db
    .selectFrom('connections')
    .select(['id', 'config', 'credential_sealed'])
    .where('id', '=', id)
    .where('integration', '=', tracker)
    .where('disabled_at', 'is', null)
    .executeTakeFirst();
}

type Row = NonNullable<Awaited<ReturnType<typeof connectionRow>>>;

// The workspace's connection to `tracker`: GitHub's, only while its issues are there.
function scopeOf(tracker: TypedTracker, workspace: Workspace): Scope | null {
  if (tracker === 'github') return workspace.issues_connection_id ? { connectionId: String(workspace.issues_connection_id) } : null;
  if (tracker === 'linear') {
    const linear = linearScopeOf(workspace.issues_scope);
    return linear ? { connectionId: linear.connectionId } : null;
  }

  const jira = jiraScopeOf(workspace.issues_scope);

  return jira ? { connectionId: jira.connectionId, project: jira.projectKey } : null;
}

async function typesOf(tracker: TypedTracker, row: Row, { project }: Scope, known: boolean): Promise<readonly TrackerType[] | null> {
  if (tracker === 'github') return GITHUB_TYPES;
  if (tracker === 'linear') return LINEAR_TYPES;

  const credential = openedJira(openCredential(row.credential_sealed, config.connectionsKey));
  if (!credential || !project) return null;

  const key = `${row.id}:${project}`;
  if (known) return reads.last(key)?.value ?? null;

  const issues = new JiraIssues({
    connectionId: row.id,
    client: new JiraClient(fetchTransport(credential)),
    site: credential.site,
    project,
    profile: 'personal',
    identity: null,
  });

  return reads.get(key, () => issues.types()).catch(() => null);
}

const choicesOf = (row: Pick<Row, 'config'>) => typeChoicesOf((row.config.issues as Record<string, unknown> | undefined)?.types);

// The types of the workspace's tracker, each as it's listed now. Null without
// one, or when it doesn't answer. `known`: the ones last read, without asking it.
export async function trackerTypes(db: Querier, tracker: TypedTracker, workspace: Workspace, { known = false } = {}): Promise<TypesView | null> {
  const scope = scopeOf(tracker, workspace);
  const row = scope && (await connectionRow(db, tracker, scope.connectionId));
  if (!row) return null;

  const types = await typesOf(tracker, row, scope, known);
  if (!types?.length) return null;

  const choices = choicesOf(row);

  return { connection: String(row.id), types: types.map((t) => ({ id: t.id, name: t.name, shown: shownAs(t, choices), options: t.options })) };
}

export async function setTrackerType(login: string, tracker: TypedTracker, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = getDb();
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const scope = scopeOf(tracker, workspace);
  const row = scope && (await connectionRow(db, tracker, scope.connectionId));
  if (!row || String(row.id) !== body.connection)
    throw new SettingsError(`los issues de este workspace no son los de esa conexión de ${NAMES[tracker]}`, { status: 409 });

  const types = await typesOf(tracker, row, scope, false);
  if (!types) throw new SettingsError(`${NAMES[tracker]} no respondió con sus tipos`, { status: 502 });
  const type = types.find((t) => t.id === body.type);
  if (!type) throw new SettingsError(`ese tipo no está entre los de ${NAMES[tracker]}`, { status: 422 });
  const { shown } = body;
  if (!isShownAs(shown) || !type.options.includes(shown)) throw new SettingsError(`${type.name} no se puede mostrar así`, { status: 422 });

  const before = await db.transaction().execute(async (trx) => {
    // Read again, for itself: two types changed at once are both kept.
    const { config: now } = await trx.selectFrom('connections').select('config').where('id', '=', row.id).forUpdate().executeTakeFirstOrThrow();
    const { types: _types, ...rest } = (now.issues ?? {}) as Record<string, unknown>;
    const { [type.id]: _had, ...others } = choicesOf({ config: now });
    const next = shown === type.default ? others : { ...others, [type.id]: shown };
    const issues = Object.keys(next).length ? { ...rest, types: next } : rest;

    await trx
      .updateTable('connections')
      .set({ config: JSON.stringify({ ...now, issues }) })
      .where('id', '=', row.id)
      .execute();
    await recordEvent(
      trx,
      { source: 'integrations', connectionId: row.id },
      { entity: { type: 'connection', id: row.id }, kind: 'connection.shown_type', payload: { by: login, type: type.id, shown } },
    );

    return shownAs(type, choicesOf({ config: now }));
  });

  await listAgain(db, tracker, String(row.id));
  const where = `${NAMES[tracker]} · qué se muestra`;
  await record({
    login,
    what: workspace.slug === 'default' ? `Integraciones · ${where}` : `Integraciones · ${workspace.name} · ${where}`,
    from: `${type.name}: ${SHOWN_NAMES[before]}`,
    to: `${type.name}: ${SHOWN_NAMES[shown]}`,
  });
}

// What's listed is read again with the change: the connection is built anew,
// since it keeps its settings a while, and GitHub's repos are listed from their read.
async function listAgain(db: Querier, tracker: TypedTracker, connectionId: string): Promise<void> {
  connectionRegistry().forget(connectionId);
  await workspacesChanged();
  if (tracker !== 'github') return;

  const repos = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select('projects.repo')
    .where('workspaces.issues_connection_id', '=', connectionId)
    .where('projects.archived_at', 'is', null)
    .execute();
  for (const { repo } of repos) notifyChange({ type: 'github', repo, wait: true });
}
