import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { Access } from '@domains/access/types.js';

// Starting again the services of a preview that went down (#1564), from its panel.

const REPO = 'northwind/shoppingcart';
const launched = vi.hoisted(() => vi.fn((..._: unknown[]) => 1));
vi.mock('@platform/workers/worker-launch.js', async (importOriginal) => ({ ...(await importOriginal<object>()), launchWorker: launched }));
const pr = vi.hoisted(() => ({ state: 'OPEN' }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemContext: async () => ({
    entry: { productRepo: 'northwind/shoppingcart', productRepoPath: '/nonexistent', worktreeBasePath: '/nonexistent' },
    detail: { pr: { number: 27, state: pr.state, headRefName: 'ronin/27' } },
  }),
}));

const { previewVarsRoutes } = await import('../routes/preview-vars.js');
const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { writePreview } = await import('@domains/previews/preview/state.js');

const access = (acciones: boolean): Access => ({
  admin: false,
  repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones, desplegar: false } }],
});
const ask = (can = true) =>
  previewVarsRoutes().request(`/${encodeURIComponent(`${REPO}#27`)}/preview-restart`, { method: 'POST' }, {
    session: { login: 'ana-dev', token: 't' },
    access: access(can),
  } as never);
const preview = (status: 'up' | 'paused') =>
  withActiveRepo({ productRepo: REPO } as never, () =>
    writePreview({ prNumber: 27, status, dir: '/w', appName: 'web', sha: 'aaaaaaa', url: 'https://h:20001' } as never),
  );

describe.skipIf(!TEST_DATABASE_URL)('POST /api/items/:id/preview-restart', () => {
  useTestDb(['commands', 'pr_previews']);

  beforeEach(() => {
    launched.mockClear();
    pr.state = 'OPEN';
  });

  it('launches its worker once, though it is asked twice', async () => {
    await preview('up');

    const [first, second] = [await ask(), await ask()];

    const { command } = (await first.json()) as { command: string };
    expect([first.status, await second.json()]).toEqual([202, { command }]);
    expect(launched.mock.calls).toEqual([['domains/previews/worker', { repo: REPO, prNumber: 27, action: 'restart', command }]]);
  });

  it('is refused without permission, on a closed pull request, and when the preview is not up', async () => {
    await preview('paused');

    const paused = await ask();
    const reader = await ask(false);
    pr.state = 'MERGED';
    const closed = await ask();

    expect([paused.status, reader.status, closed.status]).toEqual([409, 403, 409]);
    expect(launched).not.toHaveBeenCalled();
  });
});
