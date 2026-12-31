import { getDb } from '@platform/db/db.js';
import { visibleRepos } from '@domains/access/visible.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { specIssueOf, specStateText } from '@domains/chat/spec.js';
import { branchIdOf } from '@domains/model/stack.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { findIssues } from '@platform/integrations/registry/find-issues.js';
import { issuesOf } from '@platform/integrations/registry/issues-of.js';
import { isTrackerKey } from '@platform/actions/catalog/chat.js';
import { DASHBOARD_API } from '@platform/actions/catalog/chat/dashboard-api.js';
import { filesIn } from './repo-files.js';
import { readChecks } from './checks.js';
import { readApi } from './dashboard-api.js';
import { rootBranchOf } from '@apps/api/dashboard/items/actions/branches.js';
import { itemContext } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Discussion } from '@apps/api/dashboard/items/types.js';

// What a session of the chat reads beyond its folder (#959, #1652): an issue
// or a pull request whole, its checks, and the dashboard's API
// (dashboard-api.ts). The API reads it with the access of who wrote the
// message (personOf), through the same reads as the page: an item or a
// repository they don't see in ronin is one that isn't there. Nothing here writes.

export const READ_ACTIONS = new Set<string>(['read.item', 'read.checks', DASHBOARD_API]);

export type Read = { result: Record<string, unknown> } | { why: string };

// By the row's action: `ronin` also writes, as another one (writes.ts).
export const isReadAction = (action: string) => READ_ACTIONS.has(action);

// tone: keep, an answer to the agent.
export const NOT_SEEN = 'Ese issue o pull request no existe, o quien te escribió no lo ve en ronin.';
// tone: keep, an answer to the agent.
export const REPO_NOT_SEEN = 'Ese repositorio no está en ronin, o quien te escribió no lo ve.';
// tone: keep, an answer to the agent.
export const WORK_NOT_SEEN = 'Ese issue no está en el tracker de los workspaces que ve quien te escribió.';
// tone: keep, an answer to the agent.
export const NO_TRACKER = 'Los workspaces que ve quien te escribió no tienen Jira ni Linear: sus issues son de GitHub y van como #27.';

const MAX_BODY = 12_000;
const MAX_COMMENT = 2_000;
const MAX_COMMENTS = 30;

const cropped = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n[…recortado]` : text);

// `#27` is of the conversation's repository.
const itemId = (given: unknown, repo: string) => {
  const ref = String(given ?? '');

  return ref.startsWith('#') ? `${repo}${ref}` : ref;
};

const said = (c: { author: string; body: string; createdAt?: string }) => ({ author: c.author, at: c.createdAt ?? '', body: cropped(c.body, MAX_COMMENT) });

function discussionOf(d: Discussion) {
  return {
    number: d.number,
    title: d.title,
    state: d.state,
    url: d.url,
    author: d.author,
    body: cropped(d.body, MAX_BODY),
    comments: d.comments.slice(-MAX_COMMENTS).map(said),
    ...(d.baseRefName ? { base: d.baseRefName, head: d.headRefName ?? '' } : {}),
    ...(d.isDraft !== undefined ? { draft: d.isDraft } : {}),
    ...(d.reviewDecision ? { reviewDecision: d.reviewDecision } : {}),
    ...(d.reviews?.length ? { reviews: d.reviews.map((r) => ({ author: r.author, state: r.state, body: cropped(r.body, MAX_COMMENT) })) } : {}),
    ...(d.threads?.length ? { threads: d.threads.map((t) => ({ path: t.path, line: t.line, resolved: t.isResolved, comments: t.comments.map(said) })) } : {}),
    ...(d.files ? { files: d.files, changedFiles: d.changedFiles ?? d.files.length } : {}),
  };
}

// The repos of `repo`'s workspaces, among the ones the person sees: a tracker's issue may be worked in any.
async function repoSiblings(repo: string, seen: string[]): Promise<string[]> {
  const rows = await getDb()
    .selectFrom('projects as own')
    .innerJoin('projects as other', 'other.workspace_id', 'own.workspace_id')
    .select('other.repo')
    .where('own.repo', '=', repo)
    .execute();

  return [...new Set([repo, ...rows.map((r) => r.repo).filter((r) => seen.includes(r))])];
}

// How its spec is: approved, stopped or still talked over. Nothing without one.
async function specOf(repos: string[], issue: string | null): Promise<{ spec?: string }> {
  const text = issue === null ? null : await specStateText(getDb(), repos, issue);

  return text ? { spec: text } : {};
}

async function readItem(person: Person, id: string) {
  const ctx = await itemContext(person.access, id);
  if (!ctx) return { why: NOT_SEEN };

  const { issue, pr, work } = ctx.detail;

  return {
    result: {
      item: id,
      ...(issue ? { issue: discussionOf(issue) } : {}),
      ...(work
        ? {
            work: {
              tracker: work.tracker,
              key: work.key,
              title: work.title,
              state: work.stateName,
              url: work.url,
              body: cropped(work.body, MAX_BODY),
              comments: work.comments.slice(-MAX_COMMENTS).map(said),
            },
          }
        : {}),
      ...(pr ? { pr: discussionOf(pr) } : {}),
      ...(issue || work ? await specOf([ctx.entry.productRepo], specIssueOf(id, ctx.entry.productRepo)) : {}),
    },
  };
}

// An issue of a workspace's tracker by its key (#1124, `SAN-39`): in the
// trackers of the workspaces whose repositories the person sees, the
// conversation's first. Read with the connection's account, as the page of
// a tracker's issue is: what limits it is which workspaces the person sees.
async function readWork(person: Person, key: string, repo: string) {
  const repos = (await visibleRepos(person.access)).map((r) => r.productRepo).sort((a, b) => Number(b === repo) - Number(a === repo));
  const tried = new Set<string>();
  for (const name of repos) {
    const tracker = await issuesOf(name).catch(() => null);
    if (!tracker || tracker.integration === 'github' || tried.has(tracker.connectionId)) continue;
    tried.add(tracker.connectionId);

    const work = (await tracker.issues.search(key, { first: 5 })).find((w) => w.key.toLowerCase() === key.toLowerCase());
    if (!work) continue;

    const [comments, children] = await Promise.all([tracker.issues.comments(work.ref, { last: MAX_COMMENTS }), tracker.issues.children?.(work.ref) ?? []]);

    return {
      result: {
        item: work.key,
        ...(await specOf(await repoSiblings(name, repos), branchIdOf(work.key))),
        work: {
          tracker: tracker.integration,
          key: work.key,
          title: work.title,
          state: work.stateName,
          assignee: work.assignee?.login ?? null,
          url: work.url,
          body: cropped(work.body, MAX_BODY),
          comments: comments.map((c) => said({ author: c.author ?? '', body: c.body, createdAt: c.createdAt.toISOString() })),
          ...(children.length
            ? { children: children.map((c) => ({ key: c.key, title: c.title, state: c.stateName, assignee: c.assignee?.login ?? null, url: c.url })) }
            : {}),
        },
      },
    };
  }

  return { why: tried.size ? WORK_NOT_SEEN : NO_TRACKER };
}

const repoSeen = async (person: Person, given: unknown) =>
  (await visibleRepos(person.access)).find((r) => r.productRepo.toLowerCase() === String(given).toLowerCase());

// With the connection's account, as readWork: what limits it is which repositories the person sees.
export async function searchIssues(person: Person, query: string, repo: string): Promise<Read> {
  const entry = await repoSeen(person, repo);
  if (!entry) return { why: REPO_NOT_SEEN };

  try {
    return { result: { repo: entry.productRepo, ...(await findIssues(entry.productRepo, query)) } };
  } catch (error) {
    if (error instanceof IntegrationError && error.code === 'not_found') return { why: error.message };
    throw error;
  }
}

// The ones the person sees, read now: one added a moment ago is there (#1161).
export async function readRepos(person: Person): Promise<Read> {
  const repos = await visibleRepos(person.access);

  return {
    result: { repos: repos.map((r) => ({ repo: r.productRepo, base: rootBranchOf(r) })) },
  };
}

export async function readFiles(person: Person, input: { repo: string; path?: string; search?: string }): Promise<Read> {
  const entry = await repoSeen(person, input.repo);
  if (!entry) return { why: REPO_NOT_SEEN };

  return filesIn(entry, { path: input.path, search: input.search });
}

// What it read, or why not.
export async function readFor(person: Person, row: Pick<ChatAction, 'name' | 'repo' | 'item' | 'input'>): Promise<Read> {
  if (row.name === DASHBOARD_API) return readApi(person, row);
  if (row.name === 'read.checks') return readChecks(person, itemId(row.input.item, row.repo));

  const item = String(row.input.item);

  return isTrackerKey(item) ? readWork(person, item, row.repo) : readItem(person, itemId(item, row.repo));
}
