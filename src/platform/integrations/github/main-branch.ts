import { IntegrationError } from '../contract/errors.js';
import type { GithubClient } from './client.js';

// Whether a repository's main branch just broke (#961): its last commits
// whose checks ended, one query for all.

export interface MainCommit {
  sha: string;
  title: string;
  at: string;
}

export interface MainState {
  branch: string;
  // 'unknown': none of the last ones ended, or it has no checks.
  state: 'passing' | 'failing' | 'unknown';
  // The first one that failed after one that passed; null when it isn't among the last ones.
  since: MainCommit | null;
  last: MainCommit | null;
}

const QUERY = `query MainBranch($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name target { ... on Commit { history(first: 15) { nodes {
      oid messageHeadline committedDate statusCheckRollup { state }
    } } } } }
  }
}`;

interface Node {
  oid: string;
  messageHeadline: string;
  committedDate: string;
  statusCheckRollup: { state: string } | null;
}

interface Answer {
  repository: { defaultBranchRef: { name: string; target: { history?: { nodes: Node[] } } } | null } | null;
}

const commit = (node: Node): MainCommit => ({ sha: node.oid, title: node.messageHeadline, at: node.committedDate });
const failed = (node: Node) => node.statusCheckRollup!.state !== 'SUCCESS';

export async function probeMain(client: GithubClient, repo: string): Promise<MainState> {
  const [owner, name] = repo.split('/');
  const data = await client.graphql<Answer>(QUERY, { owner, name }, { missingOk: true });
  if (!data?.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo}`);

  const ref = data.repository.defaultBranchRef;
  const branch = ref?.name ?? 'main';
  // Still running says nothing yet: the one before does.
  const ended = (ref?.target.history?.nodes ?? []).filter((node) => ['SUCCESS', 'FAILURE', 'ERROR'].includes(node.statusCheckRollup?.state ?? ''));
  const [last] = ended;
  if (!last) return { branch, state: 'unknown', since: null, last: null };
  if (!failed(last)) return { branch, state: 'passing', since: null, last: commit(last) };

  const passed = ended.findIndex((node) => !failed(node));

  return { branch, state: 'failing', since: passed > 0 ? commit(ended[passed - 1]!) : null, last: commit(last) };
}
