import type { ProjectRef, ProjectTeam } from '@platform/integrations/contract/code.js';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError, isIntegrationError } from '@platform/integrations/contract/errors.js';
import { repoOf } from '../shared.js';
import type { GithubCodeCore } from './core.js';
import {
  ASKED_OF,
  FIND_REVIEWERS,
  REVIEW_ASKS,
  SUGGESTED_REVIEWERS,
  type AskedOf,
  type FoundReviewers,
  type ReviewAsks,
  type SuggestedReviewers,
} from './queries.js';

// Whom a mention reaches (#1198): GitHub notifies who can read the
// repository, and says nothing of the rest. In a public one, anybody with an
// account has the `read` permission.

export async function unreachable(core: GithubCodeCore, project: ProjectRef, logins: string[]): Promise<string[]> {
  const repo = repoOf(project.repo);
  const reads = await Promise.all(logins.map((login) => canRead(core, repo.fullName, login)));

  return logins.filter((_, i) => !reads[i]);
}

async function canRead(core: GithubCodeCore, repo: string, login: string): Promise<boolean> {
  try {
    const { data } = await core.client.rest<{ permission: string }>('GET', `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`);

    return data.permission !== 'none';
  } catch (error) {
    // No such account.
    if (isIntegrationError(error, 'not_found')) return false;

    throw error;
  }
}

// Asked for by name (#1146). GitHub refuses all of them if one can't be.
export async function requestReview(core: GithubCodeCore, ref: ExternalRef, logins: string[], as: IdentityRef | null, teams: string[] = []): Promise<string[]> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);
  const pull = await core.restPull(client, repo, number);
  if (pull.state !== 'open') throw new IntegrationError('conflict', `${ref.id} no está abierto`);

  const { data } = await client.rest<{ requested_reviewers?: Array<{ login: string }> }>(
    'POST',
    `/repos/${repo.fullName}/pulls/${number}/requested_reviewers`,
    { reviewers: logins, ...(teams.length ? { team_reviewers: teams } : {}) },
  );

  return (data.requested_reviewers ?? []).map((r) => r.login);
}

export async function unrequestReview(core: GithubCodeCore, ref: ExternalRef, logins: string[], as: IdentityRef | null, teams: string[] = []): Promise<void> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);

  await client.rest('DELETE', `/repos/${repo.fullName}/pulls/${number}/requested_reviewers`, {
    reviewers: logins,
    ...(teams.length ? { team_reviewers: teams } : {}),
  });
}

const personOf = (user: { login: string; databaseId: number }): IdentityRef => ({ id: String(user.databaseId), login: user.login });

export async function suggestedReviewers(core: GithubCodeCore, ref: ExternalRef): Promise<IdentityRef[]> {
  const { repo, number } = core.parseRef(ref);
  const data = await core.client.graphql<SuggestedReviewers>(SUGGESTED_REVIEWERS, { owner: repo.owner, name: repo.name, number });
  const pull = data.repository?.pullRequest;
  if (!pull) throw new IntegrationError('not_found', `GitHub: no hay un pull request ${repo.fullName}#${number}`);

  return pull.suggestedReviewers.flatMap((s) => (s ? [personOf(s.reviewer)] : []));
}

export async function findReviewers(core: GithubCodeCore, project: ProjectRef, query: string): Promise<IdentityRef[]> {
  const repo = repoOf(project.repo);
  const { repository } = await core.client.graphql<FoundReviewers>(FIND_REVIEWERS, { owner: repo.owner, name: repo.name, query });
  if (!repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

  return repository.assignableUsers.nodes.map(personOf);
}

// The teams with access to the repository. A token that can't read them, or
// a person's repository, has none.
export async function projectTeams(core: GithubCodeCore, project: ProjectRef): Promise<ProjectTeam[]> {
  try {
    const teams = await core.client.paginate<ProjectTeam>(`/repos/${repoOf(project.repo).fullName}/teams`);

    return teams.map(({ slug, name }) => ({ slug, name }));
  } catch (error) {
    if (isIntegrationError(error, 'not_found') || isIntegrationError(error, 'forbidden')) return [];

    throw error;
  }
}

// As many repositories as fit in one search.
const REPOS_PER_SEARCH = 20;

// GitHub's `review-requested` finds what was asked of their teams too.
export async function askedOf(core: GithubCodeCore, projects: ProjectRef[], login: string): Promise<Array<{ repo: string; number: number }>> {
  const groups = Array.from({ length: Math.ceil(projects.length / REPOS_PER_SEARCH) }, (_, i) =>
    projects.slice(i * REPOS_PER_SEARCH, (i + 1) * REPOS_PER_SEARCH),
  );
  const found = await Promise.all(
    groups.map((group) =>
      core.client.graphql<AskedOf>(ASKED_OF, {
        query: ['is:pr is:open', `review-requested:${login}`, ...group.map((p) => `repo:${repoOf(p.repo).fullName}`)].join(' '),
      }),
    ),
  );

  return found.flatMap(({ search }) => search.nodes.flatMap((n) => (n?.repository ? [{ repo: n.repository.nameWithOwner, number: n.number! }] : [])));
}

export async function reviewAsks(core: GithubCodeCore, ref: ExternalRef): Promise<{ people: IdentityRef[]; teams: string[] }> {
  const { repo, number } = core.parseRef(ref);
  const data = await core.client.graphql<ReviewAsks>(REVIEW_ASKS, { owner: repo.owner, name: repo.name, number });
  const pull = data.repository?.pullRequest;
  if (!pull) throw new IntegrationError('not_found', `GitHub: no hay un pull request ${repo.fullName}#${number}`);

  const asked = pull.reviewRequests.nodes.flatMap((n) => n.requestedReviewer ?? []);

  return {
    people: asked.flatMap((a) => (a.login ? [{ id: String(a.databaseId), login: a.login }] : [])),
    teams: asked.flatMap((a) => a.slug ?? []),
  };
}

// Reading them takes the organization's «Members» permission.
export async function teamMembers(core: GithubCodeCore, project: ProjectRef, team: string): Promise<IdentityRef[]> {
  const repo = repoOf(project.repo);
  const members = await core.client.paginate<{ id: number; login: string }>(
    `/orgs/${encodeURIComponent(repo.owner)}/teams/${encodeURIComponent(team)}/members`,
  );

  return members.map((m) => ({ id: String(m.id), login: m.login }));
}
