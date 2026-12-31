import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunContext } from '@platform/agents/run-record.js';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { RepoGithub } from '../types.js';

const REPO = 'northwind/shoppingcart';
const state = vi.hoisted(() => ({ gh: undefined as unknown, closed: null as unknown, repos: [] as string[] }));
vi.mock('@domains/access/visible.js', async (original) => ({
  ...(await original<object>()),
  visibleRuns: async () => [],
  visibleRepos: async () => state.repos.map((productRepo) => ({ productRepo })),
}));
vi.mock('../github.js', async (original) => ({ ...(await original<object>()), repoGithub: async () => state.gh }));
vi.mock('../works.js', async (original) => ({ ...(await original<object>()), closedWork: async () => state.closed, closedSlice: async () => null }));

const { runEnded, runStarted } = await import('@platform/agents/runs-store.js');
const { itemsRoutes } = await import('../routes.js');

const DAY = 24 * 60 * 60 * 1000;
const idOf = (days: number, name: string) => `${new Date(Date.now() - days * DAY).toISOString().slice(0, 10).replaceAll('-', '')}T120000-${name}`;

// The runs from before the ones an item's page lists. Invented data.
describe.skipIf(!TEST_DATABASE_URL)('the older runs of an item', () => {
  const db = useTestDb(['runs']);

  beforeEach(() => {
    state.gh = undefined;
    state.closed = null;
    state.repos = [REPO];
  });

  const ran = async (days: number, name: string, over: Partial<RunContext>, ended = true) => {
    const runId = idOf(days, name);
    const at = new Date(Date.now() - days * DAY).toISOString();
    await runStarted(db(), runId, { repo: REPO, taskType: 'fix-issue', label: 'x', account: 'equipo', worktree: '/w', ...over }, at);
    if (ended) await runEnded(db(), runId, { endedAt: at, durationMs: 1000, outcome: 'ok', steps: 3 });
  };
  const older = async (id: string, after = '') => {
    const res = await itemsRoutes().request(`/${encodeURIComponent(id)}/older-runs${after && `?after=${after}`}`, {}, {
      access: {},
      session: { login: 'ana-dev' },
    } as never);
    const { runs = [], more } = (await res.json()) as { runs?: Array<{ runId: string; state: string; skill?: string }>; more?: boolean };

    return { status: res.status, more, last: runs.at(-1)?.runId, runs: runs.map((run) => [run.runId.split('-').at(-1), run.state]) };
  };

  it('are the ones from before the 14 days, newest first, and one without an end was cut', async () => {
    await ran(3, 'reciente', { issueNumber: 42 });
    await ran(40, 'vieja', { issueNumber: 42 });
    await ran(20, 'cortada', { issueNumber: 42 }, false);
    await ran(20, 'ajena', { issueNumber: 7 });
    await ran(20, 'otro', { issueNumber: 42, repo: 'contoso/contoso' });

    const read = await older(`${REPO}#42`);

    expect(read).toMatchObject({
      status: 200,
      more: false,
      runs: [
        ['cortada', 'cut'],
        ['vieja', 'ok'],
      ],
    });
  });

  it('are not told to who does not see the repository', async () => {
    await ran(20, 'vieja', { issueNumber: 42 });
    state.repos = ['contoso/contoso'];

    const read = await older(`${REPO}#42`);

    expect(read).toMatchObject({ status: 404, runs: [] });
  });

  it('are found by the work once it ended, and by its label for what has no number', async () => {
    await ran(20, 'trabajo', { workId: '9' });
    await ran(21, 'cambio', { prNumber: 43, taskType: 'review-pr' });
    await ran(22, 'version', { taskType: 'release-notes', label: 'v2' });
    const notes = await older(`${REPO}:release-notes:v2`);
    state.closed = { repo: REPO, workId: '9', pr: 43 };

    const work = await older(`${REPO}#9000`);

    expect(notes.runs).toEqual([['version', 'ok']]);
    expect(work.runs).toEqual([
      ['trabajo', 'ok'],
      ['cambio', 'ok'],
    ]);
  });

  it('come a page at a time, each run once, also those that started at the same moment', async () => {
    const names = Array.from({ length: 45 }, (_, i) => `n${String(i).padStart(2, '0')}`);
    const at = new Date(Date.now() - 20 * DAY).toISOString();
    for (const name of names)
      await runStarted(db(), idOf(20, name), { repo: REPO, taskType: 'fix-issue', label: 'x', account: 'equipo', worktree: '/w', issueNumber: 42 }, at);

    const first = await older(`${REPO}#42`);
    const second = await older(`${REPO}#42`, first.last);
    const third = await older(`${REPO}#42`, second.last);

    expect([first, second, third].map((page) => [page.runs.length, page.more])).toEqual([
      [20, true],
      [20, true],
      [5, false],
    ]);
    expect([first, second, third].flatMap((page) => page.runs.map(([name]) => name))).toEqual([...names].reverse());
  });

  it("fill a part's page past the runs of the others", async () => {
    const slice = (index: number, prNumber: number) => ({ index, prNumber, checked: false, title: `Parte ${index}` });
    const work = { id: `${REPO}#42`, number: 42, slices: [slice(1, 51), slice(2, 52)] };
    state.gh = { repo: REPO, issues: [work], prs: [], openIssues: [], prIssue: {} } as unknown as RepoGithub;
    for (let i = 0; i < 30; i++) await ran(20, `una${i}`, { issueNumber: 42, sliceIndex: 1 });
    await ran(30, 'dos', { issueNumber: 42, sliceIndex: 2 });

    const read = await older(`${REPO}#52`);

    expect(read).toMatchObject({ runs: [['dos', 'ok']], more: false });
  });

  it("on a part's page are only the part's", async () => {
    const slice = (index: number, prNumber: number) => ({ index, prNumber, checked: false, title: `Parte ${index}` });
    const work = { id: `${REPO}#42`, number: 42, slices: [slice(1, 51), slice(2, 52)] };
    state.gh = { repo: REPO, issues: [work], prs: [], openIssues: [], prIssue: {} } as unknown as RepoGithub;
    await ran(20, 'una', { issueNumber: 42, sliceIndex: 1 });
    await ran(21, 'dos', { issueNumber: 42, sliceIndex: 2 });
    await ran(22, 'review', { prNumber: 52 });

    const read = await older(`${REPO}#52`);

    expect(read.runs.map(([name]) => name)).toEqual(['dos', 'review']);
  });
});
