import type { ChangeComment, ChangeDiscussion } from '@platform/integrations/contract/code-review.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import { issueByNumber } from '@platform/integrations/registry/numbered-issues.js';
import { activeRepo } from '../agents/repo-context.js';
import { ActionRefused, type ValidAction } from './catalog.js';
import { GITHUB, isRunRead, TOOL, type RunReadName } from './catalog/reads.js';
import { readGithub } from './github-read.js';
import { useTool } from '../tools/use.js';
import { activeCode } from './ronin-writes.js';

// What a run reads of GitHub (catalog/reads.ts), through the repo's
// integrations and with the connection's credential, which the agent never
// gets. Always the run's repository: the agent names a number, never a repo.
// What people wrote comes as data in its fields, with who wrote each one.

export type RunRead = Extract<ValidAction, { name: RunReadName }>;

export const isReading = (action: ValidAction): boolean => isRunRead(action.name) && !(action.name === GITHUB && writes(action.input));

// A general comment on its pull request goes by the same action (run-writes.ts).
const writes = ({ method }: { method?: string }) => (method ?? 'GET') !== 'GET';

// `item`: what the run is about, for the record of a tool's uses.
export async function executeRead(action: RunRead, item: string | null = null): Promise<Record<string, unknown>> {
  if (action.name === GITHUB) return { ...(await readGithub(action.input, async (repo) => own(repo))) };

  if (action.name === TOOL) {
    const { productRepo: repo } = activeRepo();
    // tone: keep, an answer to the agent.
    if (action.input.repo && action.input.repo.toLowerCase() !== repo.toLowerCase())
      throw new ActionRefused(`en esta corrida solo se consultan las de ${repo}`);

    return { ...(await useTool(action.input, { repos: [repo], at: repo, login: null, item })) };
  }

  const number = numberOf(action.input.item);

  return found(number, () => readItem(number));
}

const own = (repo: string) => (repo.toLowerCase() === activeRepo().productRepo.toLowerCase() ? activeRepo().productRepo : null);

function numberOf(item: string): number {
  const [, repo = '', number] = /^(.*)#(\d+)$/.exec(item) ?? [];
  // tone: keep, an answer to the agent.
  if (!number || (repo && !own(repo))) throw new ActionRefused(`esta corrida solo lee los issues y los pull requests de ${activeRepo().productRepo}, como #27`);

  return Number(number);
}

// One number, of a pull request or of an issue: they share them.
async function readItem(number: number): Promise<Record<string, unknown>> {
  try {
    return await readChange(await activeCode(), number);
  } catch (error) {
    if (isIntegrationError(error, 'not_found')) return readIssue(number);
    throw error;
  }
}

async function found<T>(number: number, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    // tone: keep, an answer to the agent.
    if (isIntegrationError(error, 'not_found')) throw new ActionRefused(`#${number} no está en ${activeRepo().productRepo}`);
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

async function readChange(repo: RepoCode, number: number): Promise<Record<string, unknown>> {
  const ref = repo.change(number);
  const [change, { files, truncated }, discussion] = await Promise.all([repo.code.getChange(ref), repo.code.changeFiles(ref), repo.code.discussion(ref)]);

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
    ...conversation(repo, discussion),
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
