import { IntegrationError } from '../contract/errors.js';
import type { Person } from '../contract/issues.js';
import { siteOf, type JiraClient } from './client.js';
import { peopleOfAccounts } from './people.js';

// Atlassian's teams, with the same e-mail and API token as JIRA: they're
// the organization's, not the project's, and the site's gateway serves them
// (developer.atlassian.com/platform/teams). The token needs access to the
// site's teams: without it Atlassian answers 403, and people are found by
// their name instead (people.ts).

export interface JiraTeam {
  id: string;
  name: string;
}

interface TeamNode {
  teamId: string;
  displayName: string;
  state?: 'ACTIVE' | 'ARCHIVED';
}

const TEAMS_PAGE = 300;
const MEMBERS_PAGE = 50;
// So a cursor that never ends doesn't keep it reading: 3000 teams, 1000 members.
const MAX_TEAM_PAGES = 10;
const MAX_MEMBER_PAGES = 20;

const SITE_IDS = 'query RoninSite($hosts: [String!]!) { tenantContexts(hostNames: $hosts) { cloudId orgId } }';

interface SiteIds {
  cloudId: string;
  orgId: string;
}

// A site's ids don't change: read once.
const sites = new Map<string, SiteIds>();

async function siteIds(client: JiraClient, site: string): Promise<SiteIds> {
  const host = new URL(siteOf(site)).hostname;
  const had = sites.get(host);
  if (had) return had;

  const answer = await client.request<{ data?: { tenantContexts?: Array<Partial<SiteIds> | null> | null } | null }>('POST', '/gateway/api/graphql', {
    operationName: 'RoninSite',
    query: SITE_IDS,
    variables: { hosts: [host] },
  });
  const found = answer?.data?.tenantContexts?.[0];
  // GraphQL says what it refuses with a 200.
  if (!found?.cloudId || !found.orgId) throw new IntegrationError('forbidden', 'JIRA: Atlassian no dijo de qué organización es el sitio');

  const ids = { cloudId: found.cloudId, orgId: found.orgId };
  sites.set(host, ids);

  return ids;
}

async function teamsPath(client: JiraClient, site: string, rest: string, query: Record<string, string> = {}): Promise<string> {
  const { cloudId, orgId } = await siteIds(client, site);

  return `/gateway/api/public/teams/v1/org/${encodeURIComponent(orgId)}/teams${rest}?${new URLSearchParams({ siteId: cloudId, ...query })}`;
}

const teamOf = (node: TeamNode): JiraTeam => ({ id: node.teamId, name: node.displayName });

// The site's teams, by name.
export async function jiraTeams(client: JiraClient, site: string): Promise<JiraTeam[]> {
  const teams: JiraTeam[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < MAX_TEAM_PAGES; page++) {
    const path = await teamsPath(client, site, '', { size: String(TEAMS_PAGE), ...(cursor ? { cursor } : {}) });
    const read: { entities: TeamNode[]; cursor?: string | null } = await client.request('GET', path);
    teams.push(...read.entities.filter((t) => t.state !== 'ARCHIVED').map(teamOf));

    cursor = read.cursor ?? null;
    if (!cursor) break;
  }

  return teams.sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

// One team, read alone; null if there's none with that id.
export async function jiraTeam(client: JiraClient, site: string, id: string): Promise<JiraTeam | null> {
  const path = await teamsPath(client, site, `/${encodeURIComponent(id)}`);

  try {
    const team = await client.request<TeamNode>('GET', path);

    return team.state === 'ARCHIVED' ? null : teamOf(team);
  } catch (error) {
    if (error instanceof IntegrationError && error.code === 'not_found') return null;
    throw error;
  }
}

// Its people, by name: the teams' API only says their accounts.
export async function teamPeople(client: JiraClient, site: string, id: string): Promise<Person[]> {
  const path = await teamsPath(client, site, `/${encodeURIComponent(id)}/members`);
  const accounts = new Set<string>();
  let after: string | null = null;

  for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
    const read: { results: Array<{ accountId: string }>; pageInfo: { hasNextPage: boolean; endCursor?: string | null } } = await client.request('POST', path, {
      first: MEMBERS_PAGE,
      ...(after ? { after } : {}),
    });
    for (const member of read.results) accounts.add(member.accountId);

    after = read.pageInfo.hasNextPage ? (read.pageInfo.endCursor ?? null) : null;
    if (!after) break;
  }

  return peopleOfAccounts(client, [...accounts]);
}
