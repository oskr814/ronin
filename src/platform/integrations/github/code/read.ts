import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { sameIdentity } from '@platform/integrations/contract/common.js';
import { IntegrationError, isIntegrationError } from '@platform/integrations/contract/errors.js';
import type { GithubClient } from '../client.js';
import { DISABLE_AUTO_MERGE, ENABLE_AUTO_MERGE, identityOf, pullRequestsQuery, PULLS_PER_QUERY, type PullRequestNode } from '../code-nodes.js';
import type { Repo } from '../shared.js';

// What GithubCode (code.ts) reads of several pull requests at once, and
// how it turns auto-merge on and off.

// The pull requests of a repo by number, in as few queries as fit; one
// that isn't a pull request is left out.
export async function pullRequestNodes<T = PullRequestNode>(
  client: GithubClient,
  repo: Repo,
  numbers: number[],
  queryOf: (count: number) => string = pullRequestsQuery,
): Promise<Map<number, T>> {
  const nodes = new Map<number, T>();

  for (let start = 0; start < numbers.length; start += PULLS_PER_QUERY) {
    const chunk = numbers.slice(start, start + PULLS_PER_QUERY);
    const variables: Record<string, unknown> = { owner: repo.owner, name: repo.name };
    chunk.forEach((n, i) => (variables[`n${i}`] = n));

    const data = await client.graphql<{ repository: Record<string, T | null> | null }>(queryOf(chunk.length), variables, {
      missingOk: true,
    });
    if (!data?.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

    chunk.forEach((n, i) => {
      const node = data.repository![`p${i}`];
      if (node) nodes.set(n, node);
    });
  }

  return nodes;
}

// Why GitHub refuses it, by what it answers, and what to do about it. Clean:
// nothing to wait for, GitHub wants it merged now. Unstable: the same, with
// checks that the base doesn't require still going or failed.
const AUTO_MERGE_REFUSED: Array<[RegExp, string]> = [
  [
    /auto.?merge is not allowed/i,
    'El repositorio no permite el auto-merge de GitHub. Se activa en GitHub, en Settings → General → Pull Requests → Allow auto-merge. En un repositorio privado hace falta un plan de pago.',
  ],
  [/clean status/i, 'No hay nada que esperar: ya cumple las reglas de la rama y se puede mergear ahora.'],
  [
    /unstable status/i,
    'GitHub no tiene qué esperar: los checks que faltan o fallaron no son obligatorios en la rama. Se puede mergear cuando estén en verde, o hacerlos obligatorios en las reglas de la rama.',
  ],
];

// On as `as` (already on by them: nothing), or off with null.
export async function setAutoMerge(client: GithubClient, ref: ExternalRef, node: PullRequestNode, as: IdentityRef | null, mergeMethod: string): Promise<void> {
  if (node.state !== 'OPEN') throw new IntegrationError('conflict', `${ref.id} no está abierto`);

  const enabledBy = node.autoMergeRequest ? identityOf(node.autoMergeRequest.enabledBy) : null;
  if (!as) {
    if (node.autoMergeRequest) await client.graphql(DISABLE_AUTO_MERGE, { pullRequestId: node.id });
    return;
  }
  if (node.autoMergeRequest && sameIdentity(enabledBy, as)) return;

  try {
    await client.graphql(ENABLE_AUTO_MERGE, { pullRequestId: node.id, mergeMethod: mergeMethod.toUpperCase() });
  } catch (error) {
    const why = isIntegrationError(error, 'invalid') ? AUTO_MERGE_REFUSED.find(([said]) => said.test(error.message))?.[1] : undefined;
    if (why) throw new IntegrationError('conflict', why, { cause: error });

    throw error;
  }
}
