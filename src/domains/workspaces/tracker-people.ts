import type { RepoEntry } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import type { IssuesIntegration, Person } from '@platform/integrations/contract/issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';
import { SettingsError } from '@platform/config/settings-store.js';

// Who someone can be in a workspace's tracker, for Perfil: the people of
// its Linear team (#713), or in JIRA (#1371) the ones of the Atlassian team
// it chose (jira-team.ts) and, without one, whoever the name written finds:
// a JIRA project can be assigned to a thousand people, never read whole.
//
// Where they can say it comes from the database alone (trackerPlaces), for
// GET /api/settings; the people are asked of the tracker by its connection
// (#1294), workspace by workspace, only when Perfil is open.

export interface TrackerPlace {
  // What the person's choice is kept under: the workspace's slug.
  key: string;
  name: string;
  repos: string[];
  // The Linear team or the JIRA project, as people call it.
  team: string;
  // Linear's organization, or JIRA's site.
  workspace?: string;
  // The JIRA project's Atlassian team, if one was chosen.
  group?: string;
  // Its people come in a list; if not, they're found by name.
  listed: boolean;
}

interface Scope {
  team: string;
  connectionId: string;
  group?: { id: string; name: string };
  // What its list of people is of; null when it has none.
  list: string | null;
}

export type Tracker = 'linear' | 'jira';

const NAMES: Record<Tracker, string> = { linear: 'Linear', jira: 'JIRA' };
const TTL_MS = 10 * 60_000;
// How many a search shows, and from how many letters it asks.
const FOUND = 20;
const MIN_QUERY = 2;

const SCOPES: Record<Tracker, (scope: Record<string, unknown> | null) => Scope | null> = {
  linear: (scope) => {
    const linear = scope?.linear as { connectionId?: string; teamId?: string; teamKey?: string } | undefined;
    return linear?.connectionId && linear.teamId ? { team: linear.teamKey ?? '', connectionId: linear.connectionId, list: linear.teamId } : null;
  },
  jira: (scope) => {
    const jira = scope?.jira as { connectionId?: string; projectKey?: string; team?: { id: string; name: string } } | undefined;
    if (!jira?.connectionId || !jira.projectKey) return null;

    return { team: jira.projectKey, connectionId: jira.connectionId, list: jira.team?.id ?? null, ...(jira.team ? { group: jira.team } : {}) };
  },
};

// The workspaces the person sees that have the tracker chosen.
async function places(tracker: Tracker, entries: RepoEntry[]): Promise<Array<{ place: TrackerPlace; scope: Scope }>> {
  const db = getDb();
  const seen = new Set(entries.map((e) => e.productRepo));
  const [rows, projects, connections] = await Promise.all([
    db.selectFrom('workspaces').select(['id', 'slug', 'name', 'issues_scope']).execute(),
    db.selectFrom('projects').select(['workspace_id', 'repo']).where('archived_at', 'is', null).execute(),
    db.selectFrom('connections').select(['id', 'config']).where('integration', '=', tracker).execute(),
  ]);

  return rows.flatMap((w) => {
    const scope = SCOPES[tracker](w.issues_scope as Record<string, unknown> | null);
    const connection = scope && connections.find((c) => c.id === scope.connectionId);
    const repos = projects.filter((p) => p.workspace_id === w.id).map((p) => p.repo);
    if (!scope || !connection || !repos.some((r) => seen.has(r))) return [];

    const { org, site } = connection.config as { org?: unknown; site?: unknown };
    const where = tracker === 'linear' ? org : typeof site === 'string' ? site.replace(/^https:\/\//, '') : undefined;
    const place: TrackerPlace = {
      key: w.slug,
      name: w.name,
      repos,
      team: scope.team,
      ...(typeof where === 'string' ? { workspace: where } : {}),
      ...(scope.group ? { group: scope.group.name } : {}),
      listed: scope.list !== null,
    };

    return [{ place, scope }];
  });
}

export async function trackerPlaces(tracker: Tracker, entries: RepoEntry[]): Promise<TrackerPlace[]> {
  return (await places(tracker, entries)).map((p) => p.place);
}

async function scopeOf(tracker: Tracker, entries: RepoEntry[], key: string): Promise<Scope> {
  const found = (await places(tracker, entries)).find((p) => p.place.key === key);
  if (!found) throw new SettingsError(`Ese workspace no tiene ${NAMES[tracker]}, o no lo ves.`, { status: 404 });

  return found.scope;
}

const issuesOf = (scope: Scope): Promise<IssuesIntegration> => connectionRegistry().resolve(scope.connectionId, 'issues');

async function readList(scope: Scope, list: string): Promise<Person[]> {
  const issues = await issuesOf(scope);
  const people = issues.teamPeople ? await issues.teamPeople(list) : ((await issues.planning?.())?.people ?? []);

  return [...people].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

// The lists, each read once every few minutes, and the reads under way,
// which whoever asks meanwhile shares.
const lists = new Map<string, { at: number; people: Person[] }>();
const reading = new Map<string, Promise<Person[]>>();

// A read that fails keeps nothing: the next one asks again. Meanwhile,
// the last list there was, if any.
async function listOf(tracker: Tracker, scope: Scope, list: string, now: number): Promise<Person[]> {
  const id = `${tracker}:${scope.connectionId}:${list}`;
  const had = lists.get(id);
  if (had && now - had.at < TTL_MS) return had.people;

  const read =
    reading.get(id) ??
    readList(scope, list)
      .then((people) => {
        lists.set(id, { at: now, people });
        return people;
      })
      .finally(() => reading.delete(id));
  reading.set(id, read);

  try {
    return await read;
  } catch (error) {
    log.error(`ajustes: no se pudieron leer las personas de ${NAMES[tracker]} · ${scope.group?.name ?? scope.team}`, error);
    if (had) return had.people;
    throw error;
  }
}

// GET /api/settings/profile/people: the workspace's list, or who `query` finds where there's none.
export async function trackerPeople(tracker: Tracker, entries: RepoEntry[], key: string, query = '', now = Date.now()): Promise<Person[]> {
  const scope = await scopeOf(tracker, entries, key);
  if (scope.list) return listOf(tracker, scope, scope.list, now);

  const words = query.trim();
  if (words.length < MIN_QUERY) return [];

  return (await (await issuesOf(scope)).findPeople?.(words, FOUND)) ?? [];
}

// One of them, asked of the tracker alone: null if they can't be assigned anything there.
export async function trackerPerson(tracker: Tracker, entries: RepoEntry[], key: string, id: string): Promise<Person | null> {
  const issues = await issuesOf(await scopeOf(tracker, entries, key));

  return (await issues.personById?.(id)) ?? null;
}
