import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import type { ChangeComment, ChangeDiscussion } from '@platform/integrations/contract/code-review.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import { issueByNumber } from '@platform/integrations/registry/numbered-issues.js';
import { activeRepo } from '../agents/repo-context.js';
import { ActionRefused, prNumberOf, type RunScope, type ValidAction } from './catalog.js';
import { isRunRead, type RunReadName } from './catalog/reads.js';
import { checksOf } from './checks.js';
import { activeCode } from './ronin-writes.js';

// What a run reads of GitHub (catalog/reads.ts), through the repo's
// integrations and with the connection's credential, which the agent never
// gets. Always the run's repository: the agent names a number, never a repo.
// What people wrote comes as data in its fields, with who wrote each one.

export type RunRead = Extract<ValidAction, { name: RunReadName }>;

export const isReading = (action: ValidAction): action is RunRead => isRunRead(action.name);

export async function executeRead(scope: RunScope, action: RunRead): Promise<Record<string, unknown>> {
  if (action.name === 'issue.read') return found(`el issue #${action.input.number}`, () => readIssue(action.input.number));

  const number = action.input.number ?? prNumberOf(scope);
  // tone: keep, an answer to the agent.
  const what = `el PR #${number}`;
  switch (action.name) {
    case 'pr.read':
      return found(what, async () => readChange(await activeCode(), number, action.input.comments));
    case 'pr.diff':
      return found(what, async () => readDiff(await activeCode(), number, action.input.path));
    case 'pr.checks':
      return found(what, async () => checksOf(await activeCode(), number));
  }
}

async function found<T>(what: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    // tone: keep, an answer to the agent.
    if (isIntegrationError(error, 'not_found')) throw new ActionRefused(`${what} no está en ${activeRepo().productRepo}`);
    throw error;
  }
}

async function readIssue(number: number): Promise<Record<string, unknown>> {
  const repo = await issueByNumber(activeRepo().productRepo);
  const ref = repo.ref(number);
  const [work, comments] = await Promise.all([repo.issues.get(ref), repo.issues.comments(ref)]);

  return {
    issue: work.key,
    title: work.title,
    state: work.stateName || work.status,
    url: work.url,
    body: work.body,
    comments: comments.map((c) => ({ author: c.author, at: c.createdAt.toISOString(), body: c.body })),
  };
}

async function readChange(repo: RepoCode, number: number, comments: boolean): Promise<Record<string, unknown>> {
  const ref = repo.change(number);
  const [change, { files, truncated }, discussion] = await Promise.all([
    repo.code.getChange(ref),
    repo.code.changeFiles(ref),
    comments ? repo.code.discussion(ref) : null,
  ]);

  return {
    pr: change.number,
    title: change.title,
    state: change.state,
    draft: change.draft,
    author: change.author?.login ?? null,
    branch: change.branch,
    base: change.base,
    head: change.headSha,
    url: change.url,
    body: change.body,
    files: files.map(({ path, status, additions, deletions }) => ({ path, status, additions, deletions })),
    ...(truncated ? { moreFiles: true } : {}),
    ...(discussion ? conversation(repo, discussion) : {}),
  };
}

// A comment by the number the other actions take (pr.reply's commentId).
function conversation({ code }: RepoCode, { comments, reviews, threads }: ChangeDiscussion): Record<string, unknown> {
  const said = (c: ChangeComment) => ({ id: code.commentNumber(c.ref), author: c.author?.login ?? null, at: c.createdAt.toISOString(), body: c.body });

  return {
    comments: comments.map(said),
    reviews: reviews.map((r) => ({ author: r.author?.login ?? null, state: r.state, at: r.at.toISOString(), body: r.body })),
    threads: threads.map((t) => ({
      path: t.path,
      line: t.line ?? t.originalLine,
      resolved: t.resolved,
      outdated: t.outdated,
      comments: t.comments.map(said),
    })),
  };
}

// tone: keep, an answer to the agent.
const fileDiff = (f: ChangedFile) => `diff --git a/${f.previousPath ?? f.path} b/${f.path}\n${f.patch ?? '(sin diff: binario o demasiado grande)'}`;

// The diff goes as text (`output`), which ronin-act prints as it is.
async function readDiff(repo: RepoCode, number: number, path: string | undefined): Promise<Record<string, unknown>> {
  const { files, headSha, truncated } = await repo.code.changeFiles(repo.change(number));
  const shown = path ? files.filter((f) => f.path === path) : files;
  // tone: keep, an answer to the agent.
  if (path && !shown.length) throw new ActionRefused(`el PR #${number} no cambia ${path}`);

  return { pr: number, head: headSha, files: shown.length, ...(truncated ? { moreFiles: true } : {}), output: shown.map(fileDiff).join('\n') };
}
