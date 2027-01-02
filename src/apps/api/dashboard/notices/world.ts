import { config } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import type { RunSummary } from '@platform/agents/run-record.js';
import { listRuns } from '@platform/agents/runs.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { sees } from '@domains/access/access.js';
import type { Access } from '@domains/access/types.js';
import { listMeetings } from '@domains/meetings/meetings.js';
import type { Meeting } from '@domains/meetings/types.js';
import { listRequests } from '@domains/portal/requests.js';
import type { PortalRequest } from '@domains/portal/types.js';
import { repoGithub } from '@apps/api/dashboard/items/github.js';
import { buildItems, type Item } from '@apps/api/dashboard/items/list.js';
import type { RepoGithub } from '@apps/api/dashboard/items/types.js';

// What the dashboard's sidebar is made of, read once for everyone who is
// told (#1197). It doesn't say someone is looking: the periodic queries keep
// their pace.

const DAYS = 3;
// A repository nobody has read yet comes in the next pass.
const WAIT_MS = 1_000;

export interface World {
  entries: RepoEntry[];
  items: Item[];
  github: RepoGithub[];
  runs: RunSummary[];
  // Whether the pages have reviews (Ajustes → General).
  reviews: boolean;
  // Read the first time someone wants them.
  requests: () => Promise<PortalRequest[]>;
  meetings: () => Promise<Meeting[]>;
}

function once<T>(read: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | undefined;

  return () => (kept ??= read());
}

export async function readWorld(): Promise<World> {
  const [entries, runs] = await Promise.all([loadRepos(), listRuns(DAYS)]);
  const changedSince = (repo: string) => Math.max(0, ...runs.filter((run) => run.repo === repo).map((run) => Date.parse(run.endedAt ?? run.startedAt)));
  const read = await Promise.all(entries.map((entry) => repoGithub(entry, changedSince(entry.productRepo), Date.now(), { firstWaitMs: WAIT_MS })));
  const github = read.filter((gh): gh is RepoGithub => gh !== undefined && !gh.reading);
  const repos = github.map((gh) => gh.repo);

  return {
    entries: entries.filter((entry) => repos.includes(entry.productRepo)),
    items: buildItems(
      repos,
      runs.filter((run) => repos.includes(run.repo)),
      github,
    ),
    github,
    runs,
    reviews: config.reviewsEnabled,
    requests: once(listRequests),
    meetings: once(listMeetings),
  };
}

// Only the repositories the person sees.
export const worldOf = (world: World, access: Access): World => ({
  ...world,
  entries: world.entries.filter((entry) => sees(access, entry.productRepo)),
  items: world.items.filter((item) => sees(access, item.repo)),
  github: world.github.filter((gh) => sees(access, gh.repo)),
  runs: world.runs.filter((run) => sees(access, run.repo)),
});
