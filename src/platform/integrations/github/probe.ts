import { IntegrationError } from '../contract/errors.js';
import type { GithubClient } from './client.js';
import { PULLS_PER_QUERY } from './code-nodes.js';
import { runsPath, stateOf, type RestRun } from './code/ci.js';

// Whether something changed in a repository, as cheap as GitHub lets ask it
// (#503, #1293).
//
// - The list: the first page of the repository's issues by updated (pull
//   requests included), or only of its pull requests when its issues are in
//   another tracker. Whatever changes one of them (a comment, a push, a
//   close) changes it.
// - The open pull requests of a repository, all in one GraphQL query
//   (#1580): each one itself (a review, a merge, a conflict) and how many of
//   its last commit's checks are in each state. It costs one point however
//   many they are; one request each added up to thousands an hour.
// - The releases, and the workflow runs of one's tag (#1476).
//
// The list, the releases and the runs go with the ETag of their last answer:
// when nothing changed, GitHub answers 304, which doesn't count against the
// hour's limit. What a probe says is only that something moved: whoever
// shows it reads it whole.

export interface ListProbe {
  // Whether it changed since `last`. Never the first time: there's nothing to compare with.
  changed: boolean;
  // The ones changed since, up to a page of them.
  numbers: number[];
  // The ones that did move, and when: what to look at (#1476).
  moves: ListMove[];
  seen: ListSeen;
}

export interface ListMove {
  number: number;
  updatedAt: number;
  pull: boolean;
  // Only of a pull request opened since `last`.
  openedAt: number | null;
}

// The last answer's ETag, when the last one in it had changed, and which
// ones came, each with its date.
export interface ListSeen {
  etag: string | null;
  at: string | null;
  items: string[];
}

export const NO_LIST: ListSeen = { etag: null, at: null, items: [] };

const LIST = (repo: string, kind: 'issues' | 'pulls') => `/repos/${repo}/${kind}?state=all&sort=updated&direction=desc&per_page=30`;

interface ListItem {
  number: number;
  created_at: string;
  updated_at: string;
  pull_request?: unknown;
}

export async function probeList(client: GithubClient, repo: string, last: ListSeen, kind: 'issues' | 'pulls'): Promise<ListProbe> {
  const page = await client.conditional<ListItem[]>(LIST(repo, kind), last.etag);
  if (!page || page.etag === last.etag) return { changed: false, numbers: [], moves: [], seen: last };

  const dated = (item: ListItem) => `${item.number} ${item.updated_at}`;
  const seen = { etag: page.etag, at: page.data[0]?.updated_at ?? last.at, items: page.data.map(dated) };
  // GitHub gives the same list another ETag when the token changes, and an
  // App's does every hour: what tells is what came in it (#1476).
  const same = seen.items.join() === last.items.join();
  if (last.etag === null || same) return { changed: false, numbers: [], moves: [], seen };

  // One changed in the same second as the last one seen may be another.
  const items = page.data.filter((item) => last.at === null || item.updated_at >= last.at);
  const isPull = (item: ListItem) => kind === 'pulls' || Boolean(item.pull_request);
  const opened = (item: ListItem) => isPull(item) && last.at !== null && item.created_at > last.at;
  // Without the last one seen, which comes again.
  const moves = items
    .filter((item) => !last.items.includes(dated(item)))
    .map((item) => ({
      number: item.number,
      updatedAt: Date.parse(item.updated_at),
      pull: isPull(item),
      openedAt: opened(item) ? Date.parse(item.created_at) : null,
    }));

  return { changed: true, numbers: items.map((item) => item.number), moves, seen };
}

export type CheckState = 'none' | 'pending' | 'success' | 'failure';

export interface ChangeSeen {
  // What of the pull request itself matters.
  print: string;
  updatedAt: number;
  sha: string;
  // How many checks are in each state.
  counts: string;
  checks: CheckState;
}

export interface ChangeProbe {
  // Anything of it the dashboard shows moved.
  changed: boolean;
  // What the planner waits for moved: the pull request, or its checks as a whole.
  decides: boolean;
  open: boolean;
  seen: ChangeSeen;
}

interface StateCount {
  state: string;
  count: number;
}

interface WatchedNode {
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  title: string;
  updatedAt: string;
  mergeStateStatus: string;
  baseRefName: string;
  headRefOid: string;
  commits: {
    nodes: Array<{ commit: { statusCheckRollup: { contexts: { checkRunCountsByState: StateCount[]; statusContextCountsByState: StateCount[] } } | null } }>;
  };
}

const WATCHED_FIELDS = `state isDraft title updatedAt mergeStateStatus baseRefName headRefOid
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 1) {
        checkRunCountsByState { state count }
        statusContextCountsByState { state count }
      } } } } }`;

function watchedQuery(count: number): string {
  const each = Array.from({ length: count }, (_, i) => i);

  return `query WatchedPullRequests($owner: String!, $name: String!${each.map((i) => `, $n${i}: Int!`).join('')}) {
  repository(owner: $owner, name: $name) {
    ${each.map((i) => `p${i}: pullRequest(number: $n${i}) { ${WATCHED_FIELDS} }`).join('\n    ')}
  }
}`;
}

const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const ENDED_BADLY = new Set(['ACTION_REQUIRED', 'CANCELLED', 'COMPLETED', 'ERROR', 'FAILURE', 'STALE', 'STARTUP_FAILURE', 'TIMED_OUT']);

// A state GitHub adds is one that hasn't ended.
function stateOfCheck(state: string): CheckState {
  if (PASSED.has(state)) return 'success';

  return ENDED_BADLY.has(state) ? 'failure' : 'pending';
}

function together(states: CheckState[]): CheckState {
  for (const state of ['pending', 'failure', 'success'] as const) if (states.includes(state)) return state;

  return 'none';
}

function seenOf(node: WatchedNode): ChangeSeen {
  const contexts = node.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
  const some = (counts: StateCount[] = []) => counts.filter((c) => c.count > 0);
  const [runs, statuses] = [some(contexts?.checkRunCountsByState), some(contexts?.statusContextCountsByState)];
  const said = (counts: StateCount[]) => counts.map((c) => `${c.state}:${c.count}`).sort();

  return {
    print: JSON.stringify([node.state, node.isDraft, node.title, node.mergeStateStatus, node.updatedAt, node.baseRefName]),
    updatedAt: Date.parse(node.updatedAt),
    sha: node.headRefOid,
    counts: JSON.stringify([said(runs), said(statuses)]),
    checks: together([...runs, ...statuses].map((c) => stateOfCheck(c.state))),
  };
}

function probeOf(node: WatchedNode, last: ChangeSeen | null): ChangeProbe {
  const seen = seenOf(node);
  const pullMoved = last !== null && (seen.sha !== last.sha || seen.print !== last.print);

  return {
    changed: last !== null && (pullMoved || seen.counts !== last.counts),
    decides: last !== null && (pullMoved || seen.checks !== last.checks),
    open: node.state === 'OPEN',
    seen,
  };
}

// Several pull requests of a repository, by number, against what was last
// seen of each (null: never). One that can't be read is null, and doesn't
// take the others with it.
export async function probeChanges(client: GithubClient, repo: string, last: Map<number, ChangeSeen | null>): Promise<Map<number, ChangeProbe | null>> {
  const [owner, name] = repo.split('/');
  const numbers = [...last.keys()];
  const probes = new Map<number, ChangeProbe | null>();

  for (let start = 0; start < numbers.length; start += PULLS_PER_QUERY) {
    const chunk = numbers.slice(start, start + PULLS_PER_QUERY);
    const variables = { owner, name, ...Object.fromEntries(chunk.map((n, i) => [`n${i}`, n])) };
    const data = await client.graphql<{ repository: Record<string, WatchedNode | null> | null }>(watchedQuery(chunk.length), variables, { missingOk: true });
    if (!data?.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo}`);

    chunk.forEach((n, i) => {
      const node = data.repository![`p${i}`];
      probes.set(n, node ? probeOf(node, last.get(n) ?? null) : null);
    });
  }

  return probes;
}

export interface CheckTimes {
  startedAt: number | null;
  // When the last one still running started.
  pendingSince: number | null;
  // Null while one is running.
  endedAt: number | null;
}

// When a commit's check runs started and ended, which the counts don't say:
// asked for once when they start and once when they end.
export async function probeCheckTimes(client: GithubClient, repo: string, sha: string): Promise<CheckTimes> {
  const { data } = await client.rest<{ check_runs: Array<{ status: string; started_at?: string | null; completed_at?: string | null }> }>(
    'GET',
    `/repos/${repo}/commits/${sha}/check-runs?per_page=100`,
  );
  const timesOf = (runs: typeof data.check_runs, at: 'started_at' | 'completed_at') => runs.flatMap((r) => (r[at] ? [Date.parse(r[at])] : []));
  const running = data.check_runs.filter((r) => r.status !== 'completed');
  const [started, pending, ended] = [timesOf(data.check_runs, 'started_at'), timesOf(running, 'started_at'), timesOf(data.check_runs, 'completed_at')];

  return {
    startedAt: started.length ? Math.min(...started) : null,
    pendingSince: pending.length ? Math.max(...pending) : null,
    endedAt: !running.length && ended.length ? Math.max(...ended) : null,
  };
}

export interface ReleasesSeen {
  etag: string | null;
  print: string | null;
}

export const NO_RELEASES: ReleasesSeen = { etag: null, print: null };

export interface ReleasesProbe {
  // Whether there's one more or one less since `last`, or it's the first
  // time: whoever asks knows which ones it has.
  changed: boolean;
  // The last ones published, only when it changed.
  releases: Array<{ tag: string; publishedAt: Date }>;
  seen: ReleasesSeen;
}

const RELEASES_FIRST = 30;

// The published releases. What else moves in one (its files' downloads, its
// notes) isn't a change.
export async function probeReleases(client: GithubClient, repo: string, last: ReleasesSeen): Promise<ReleasesProbe> {
  const answer = await client.conditional<Array<{ tag_name: string; draft: boolean; published_at: string | null }>>(
    `/repos/${repo}/releases?per_page=${RELEASES_FIRST}`,
    last.etag,
  );
  if (!answer) return { changed: false, releases: [], seen: last };

  const releases = answer.data.flatMap((r) => (r.draft || !r.published_at ? [] : [{ tag: r.tag_name, publishedAt: new Date(r.published_at) }]));
  const seen = { etag: answer.etag, print: releases.map((r) => r.tag).join('\n') };

  return seen.print === last.print ? { changed: false, releases: [], seen } : { changed: true, releases, seen };
}

export interface RunsSeen {
  etag: string | null;
  state: CheckState | null;
}

export const NO_RUNS: RunsSeen = { etag: null, state: null };

export interface RunsProbe {
  // Whether they go another way as a whole since `last`, or it's the first time.
  changed: boolean;
  state: CheckState;
  seen: RunsSeen;
}

// The workflow runs of a release's tag, on the commit it was published with.
export async function probeRuns(client: GithubClient, repo: string, { tag, sha }: { tag: string; sha: string }, last: RunsSeen): Promise<RunsProbe> {
  const answer = await client.conditional<{ workflow_runs: RestRun[] }>(runsPath(repo, tag), last.etag);
  if (!answer) return { changed: false, state: last.state ?? 'none', seen: last };

  const states = answer.data.workflow_runs.filter((run) => run.head_sha === sha).map(stateOf);
  const state = together(states.map((s) => (s === 'skipped' ? 'success' : s)));

  return { changed: state !== last.state, state, seen: { etag: answer.etag, state } };
}
