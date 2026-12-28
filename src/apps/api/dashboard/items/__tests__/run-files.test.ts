import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@platform/agents/runs.js';
import type { IssueView, RepoGithub } from '../types.js';

const REPO = 'northwind/shoppingcart';
const state = vi.hoisted(() => ({ runs: [] as unknown[], gh: undefined as unknown, sees: true }));
const read = vi.fn();
vi.mock('@domains/access/visible.js', async (original) => ({
  ...(await original<object>()),
  visibleRuns: async () => state.runs,
  visibleRepos: async () => (state.sees ? [{ productRepo: 'northwind/shoppingcart' }] : []),
}));
vi.mock('../github.js', async (original) => ({ ...(await original<object>()), repoGithub: async () => state.gh }));
vi.mock('../works.js', async (original) => ({ ...(await original<object>()), closedWork: async () => null, closedSlice: async () => null }));
vi.mock('@platform/commands/store.js', async (original) => ({ ...(await original<object>()), listCommands: async () => [] }));
vi.mock('@domains/chat/actions/origin.js', () => ({ chatOriginOf: async () => null }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => ({}) }));
vi.mock('@platform/agents/run-changes-store.js', async (original) => ({
  ...(await original<object>()),
  readRunChanges: (_db: unknown, ids: string[], seen?: string) => read(ids, seen),
}));

const { Hono } = await import('hono');
const { itemsRoutes } = await import('../routes.js');
const { runFilesOf } = await import('../run-files.js');

// Which runs an item's page lists, and whose changes it shows (#1345): the
// page only asks for the changes of a run it lists. Invented data.
const ACCESS = {} as never;
const run = (runId: string, over: Partial<RunSummary> = {}): RunSummary => ({
  runId,
  repo: REPO,
  taskType: 'implement-slice',
  label: 'x',
  account: 'a',
  worktree: '/w',
  steps: 1,
  state: 'running',
  startedAt: `2026-12-23T10:0${runId}:00Z`,
  ...over,
});
const app = new Hono()
  .use(async (c, next) => {
    Object.assign(c.env as object, { access: ACCESS, session: { login: 'ana-dev' } });
    await next();
  })
  .route('/', itemsRoutes());
const listed = async (id: string) => {
  const res = await app.request(`/${encodeURIComponent(id)}`, {}, {});

  return ((await res.json()) as { runs: RunSummary[] }).runs.map((r) => r.runId);
};
const shown = async (id: string) => {
  read.mockClear();
  await runFilesOf(ACCESS, id);

  return read.mock.calls[0]?.[0];
};

// A spec with two parts, each with its issue; the first with its pull request.
function spec(work: Partial<IssueView>, issues: [string, string]): RepoGithub {
  const slices = issues.map((id, index) => ({
    index,
    title: `Parte ${index + 1}`,
    checked: false,
    prNumber: index === 0 ? 40 : null,
    issue: { id, key: id, url: 'u' },
  }));

  return {
    repo: REPO,
    fetchedAt: '2026-12-23T10:00:00Z',
    issues: [{ title: 'El total', url: 'u', status: 'in-progress', slices, ...work }],
    openIssues: [],
    prs: [],
    prIssue: {},
    previews: [],
    blocks: {},
  } as unknown as RepoGithub;
}

beforeEach(() => {
  read.mockReset().mockImplementation(async (ids: string[]) => (ids.length ? { runId: ids[0], version: 'a', commits: 0, agoMs: 0, files: [] } : null));
  state.sees = true;
  state.gh = { ...spec({ id: `${REPO}#12`, key: `${REPO}#12`, number: 12 }, [`${REPO}#13`, `${REPO}#14`]) };
});

describe("the files of an item's run going on", () => {
  it("asks for the item's that go on, the newest first", async () => {
    // Arrange
    state.runs = [run('1', { issueNumber: 12 }), run('2', { issueNumber: 12 }), run('3', { issueNumber: 12, state: 'ok' }), run('4', { issueNumber: 9 })];

    // Act
    const view = await runFilesOf(ACCESS, `${REPO}#12`, 'z');

    // Assert
    expect(read).toHaveBeenCalledWith(['2', '1'], 'z');
    expect(view?.run).toEqual({ runId: '2', taskType: 'implement-slice' });
  });

  it('has nothing without a run, nor for an item the person does not see', async () => {
    // Arrange
    state.runs = [];

    // Act
    const none = await runFilesOf(ACCESS, `${REPO}#12`);
    state.sees = false;
    const hidden = await runFilesOf(ACCESS, `${REPO}#12`);

    // Assert
    expect(none).toEqual({ run: null });
    expect(hidden).toBeNull();
  });
});

describe.each([
  { tracker: 'GitHub Issues', work: { id: `${REPO}#12`, key: `${REPO}#12`, number: 12 }, first: `${REPO}#13`, second: `${REPO}#14`, on: { issueNumber: 12 } },
  {
    tracker: 'another tracker',
    work: { id: 'tienda/ENG-12', key: 'ENG-12', workId: '77', tracker: { connectionId: '1', kind: 'work', id: 'x' } },
    first: 'tienda/ENG-13',
    second: 'tienda/ENG-14',
    on: { workId: '77' },
  },
])("a part's page, with $tracker", ({ work, first, second, on }) => {
  beforeEach(() => {
    state.gh = spec(work as Partial<IssueView>, [first, second]);
    state.runs = [
      // The plan, the whole work's; each part's; and one on the first's pull request.
      run('1', { ...on, taskType: 'plan-slices' }),
      run('2', { ...on, sliceIndex: 0 }),
      run('3', { ...on, sliceIndex: 1 }),
      run('4', { ...on, taskType: 'fix-findings', prNumber: 40 }),
      run('5', { taskType: 'resolve-conflicts', prNumber: 40 }),
    ];
  });

  it.each([
    ['its issue', first, ['2', '4', '5']],
    ['its pull request', `${REPO}#40`, ['2', '4', '5']],
    ['the issue of one without a pull request', second, ['3']],
  ])('lists its runs and shows their files, by %s', async (_by, id, runs) => {
    expect(await listed(id)).toEqual(runs);
    expect(await shown(id)).toEqual([...runs].reverse());
  });

  it("leaves all of them on the spec's page", async () => {
    expect(await listed(work.id)).toEqual(['1', '2', '3', '4', '5']);
  });
});
