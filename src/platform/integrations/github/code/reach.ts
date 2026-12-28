import type { ProjectRef } from '@platform/integrations/contract/code.js';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError, isIntegrationError } from '@platform/integrations/contract/errors.js';
import { repoOf } from '../shared.js';
import type { GithubCodeCore } from './core.js';
import { REVIEWER_CHOICES, type ReviewerChoices } from './queries.js';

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
export async function requestReview(core: GithubCodeCore, ref: ExternalRef, logins: string[], as: IdentityRef | null): Promise<string[]> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);
  const pull = await core.restPull(client, repo, number);
  if (pull.state !== 'open') throw new IntegrationError('conflict', `${ref.id} no está abierto`);

  const { data } = await client.rest<{ requested_reviewers?: Array<{ login: string }> }>(
    'POST',
    `/repos/${repo.fullName}/pulls/${number}/requested_reviewers`,
    { reviewers: logins },
  );

  return (data.requested_reviewers ?? []).map((r) => r.login);
}

export async function unrequestReview(core: GithubCodeCore, ref: ExternalRef, logins: string[], as: IdentityRef | null): Promise<void> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);

  await client.rest('DELETE', `/repos/${repo.fullName}/pulls/${number}/requested_reviewers`, { reviewers: logins });
}

export async function reviewerChoices(core: GithubCodeCore, ref: ExternalRef, query: string): Promise<{ knows: IdentityRef[]; people: IdentityRef[] }> {
  const { repo, number } = core.parseRef(ref);
  const data = await core.client.graphql<ReviewerChoices>(REVIEWER_CHOICES, { owner: repo.owner, name: repo.name, number, query });
  const found = data.repository;
  if (!found?.pullRequest) throw new IntegrationError('not_found', `GitHub: no hay un pull request ${repo.fullName}#${number}`);

  const who = (user: { login: string; databaseId: number }): IdentityRef => ({ id: String(user.databaseId), login: user.login });

  return {
    knows: found.pullRequest.suggestedReviewers.flatMap((s) => (s ? [who(s.reviewer)] : [])),
    people: found.assignableUsers.nodes.map(who),
  };
}
