import { withActiveRepo } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import type { TypeChoices } from '@platform/integrations/contract/shown.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { inLane } from '@platform/integrations/github/lanes.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { trackerNumbered } from '@platform/integrations/registry/numbered-issues.js';
import { log } from '@platform/logger.js';
import { closingIn, expireGithub, githubInUse, githubLanded, listedPr, openIssueOf, updateGithub, type GithubRead } from './github.js';
import type { OpenPr } from './types.js';

// What changed in a repo, read by its numbers and put in what the dashboard
// lists of it, instead of reading the repo whole each time (github.ts): with
// checks running, something moves every few seconds, and the whole read is
// what GitHub's secondary limit was spent on. The whole one stays for the
// reconciliation, and for when nobody can tell what changed.

// More than these at once is most of the list: read whole.
const MOST = 20;
const RETRY_MS = 60_000;

interface Queue {
  numbers: Set<number>;
  running: boolean;
}

const queues = new Map<string, Queue>();

export function rereadGithub(repo: string, numbers: number[]): void {
  // Nobody is looking: its next request reads it.
  if (!numbers.length || numbers.length > MOST || !githubInUse(repo)) {
    expireGithub(repo);
    return;
  }

  const queue = queues.get(repo) ?? { numbers: new Set(), running: false };
  queues.set(repo, queue);
  for (const n of numbers) queue.numbers.add(n);
  if (!queue.running) void inLane('work', () => run(repo, queue));
}

// One read at a time per repo: what changes meanwhile goes in the next.
async function run(repo: string, queue: Queue): Promise<void> {
  queue.running = true;
  let waitMs = 0;

  while (queue.numbers.size && !waitMs) {
    // A whole read under way may have started before the change: this goes over it.
    await githubLanded(repo);
    const numbers = [...queue.numbers];
    queue.numbers.clear();

    try {
      await readMoved(repo, numbers);
    } catch (error) {
      log.error(`tablero: no se pudo leer lo que cambió en ${repo} (${numbers.map((n) => `#${n}`).join(', ')})`, error);
      if (isIntegrationError(error, 'rate_limited')) {
        for (const n of numbers) queue.numbers.add(n);
        waitMs = Math.max(1_000, error.resetAt ? error.resetAt.getTime() - Date.now() : RETRY_MS);
      } else {
        expireGithub(repo);
      }
    }
  }

  if (!waitMs) {
    queue.running = false;
    return;
  }
  // Still `running`: what changes until then waits too.
  setTimeout(() => void run(repo, queue), waitMs).unref();
}

interface Moved {
  pr?: OpenPr;
  // The issues it closes, also once merged.
  closes?: number[];
  issue?: { number: number; title: string; url: string };
  ended?: { as: NonNullable<GithubRead['closed']>[number]; title: string };
}

async function readMoved(repo: string, numbers: number[]): Promise<void> {
  const entry = (await loadRepos()).find((r) => r.productRepo === repo);
  if (!entry) return;

  await withActiveRepo(entry, async () => {
    const code = await codeOf(repo);
    const changes = await code.code.listChanges(code.project, { numbers });
    const moved = new Map<number, Moved>();

    for (const change of changes) {
      if (change.state === 'open') moved.set(change.number, { pr: await listedPr(change), closes: closingIn(repo, change) });
      else moved.set(change.number, { closes: closingIn(repo, change), ended: { as: change.state, title: change.title } });
    }
    for (const [number, issue] of await issuesOf(
      repo,
      numbers.filter((n) => !moved.has(n)),
    ))
      moved.set(number, issue);

    updateGithub(repo, (github) => withMoved(github, moved));
  });
}

// The ones that aren't pull requests: the tracker's, where it numbers them.
async function issuesOf(repo: string, numbers: number[]): Promise<Array<[number, Moved]>> {
  const numbered = numbers.length ? await trackerNumbered(repo) : null;
  if (!numbered) return [];

  const choices = (await numbered.issues.typeChoices?.()) ?? {};
  const read = await Promise.all(
    numbers.map(async (number): Promise<Array<[number, Moved]>> => {
      try {
        return [[number, movedIssue(number, await numbered.issues.get(numbered.ref(number)), choices)]];
      } catch (error) {
        // Deleted, or moved to another repo.
        if (isIntegrationError(error, 'not_found')) return [[number, {}]];
        throw error;
      }
    }),
  );

  return read.flat();
}

const movedIssue = (number: number, work: ExternalWork, choices: TypeChoices): Moved =>
  work.status === 'open'
    ? { issue: openIssueOf(number, work, choices) }
    : { ended: { as: work.closedReason === 'not_planned' ? 'not_planned' : 'completed', title: work.title } };

// In its place, or first: the lists go by the last changed.
function put<T extends { number: number }>(list: T[], number: number, item: T | undefined): T[] {
  if (!item) return list.filter((x) => x.number !== number);

  return list.some((x) => x.number === number) ? list.map((x) => (x.number === number ? item : x)) : [item, ...list];
}

const without = <T>(record: Record<number, T>, number: number): Record<number, T> =>
  Object.fromEntries(Object.entries(record).filter(([n]) => Number(n) !== number));

export function withMoved(github: GithubRead, moved: Map<number, Moved>): GithubRead {
  let next = github;

  for (const [number, { pr, closes, issue, ended }] of moved) {
    next = {
      ...next,
      prs: put(next.prs, number, pr),
      openIssues: put(next.openIssues, number, issue),
      closing: { ...without(next.closing, number), ...(closes ? { [number]: closes } : {}) },
      closed: { ...without(next.closed ?? {}, number), ...(ended ? { [number]: ended.as } : {}) },
      closedTitles: { ...without(next.closedTitles ?? {}, number), ...(ended ? { [number]: ended.title } : {}) },
    };
  }

  return { ...next, closedBy: closedByOf(next) };
}

// What the read whole said, and the ones a merge just closed: whichever of
// the two was heard of first.
function closedByOf({ closed = {}, closing, closedBy = {} }: GithubRead): Record<number, number> {
  const done = (issue: number) => closed[issue] === 'completed';
  const merged = Object.entries(closing).flatMap(([pr, issues]) =>
    closed[Number(pr)] === 'merged' ? issues.map((issue) => [issue, Number(pr)] as const) : [],
  );

  return Object.fromEntries([...Object.entries(closedBy).map(([issue, pr]) => [Number(issue), pr] as const), ...merged].filter(([issue]) => done(issue)));
}
