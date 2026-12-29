import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

// When the shared copy of the base data is made (#1586), and what stays of each try.

vi.mock('@platform/logger.js', async (importOriginal) => ({ ...(await importOriginal<object>()), log: { error: vi.fn(), info: vi.fn() } }));
let db: Db;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));
vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/w' }),
}));
let main = 'aaaaaaa1';
vi.mock('@platform/host/host.js', () => ({ host: () => ({ exec: async () => ({ stdout: `${main}\n` }) }) }));
const launchWorker = vi.fn();
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (...args: unknown[]) => launchWorker(...args) }));
let busy = false;
vi.mock('@platform/workers/worktree-lock.js', () => ({
  worktreeLock: () => ({ busy: async () => busy, acquire: async () => !busy, wait: async () => !busy, release: async () => {} }),
}));
const release = vi.fn();
let room = true;
vi.mock('@domains/runtime/budget.js', () => ({ takeAppTurn: async () => (room ? { release } : null) }));
vi.mock('@domains/runtime/manifest.js', () => ({ manifestAt: async () => ({ raw: '{}', from: 'ronin' }) }));
const buildBaseCopy = vi.fn();
const removeAppCheckout = vi.fn(async () => {});
vi.mock('@domains/runtime/app.js', () => ({
  buildBaseCopy: (...args: unknown[]) => buildBaseCopy(...args),
  checkoutAgent: async () => null,
  ensureAppWorktree: async () => '/w/base-data-web',
  removeAppCheckout: () => removeAppCheckout(),
}));

const { askBaseData, baseDataOf, baseDataView, makeBaseData, wantBaseData } = await import('../base-data.js');
const REPO = 'northwind/shoppingcart';
const steps = [{ step: 'seed', ms: 4000, outcome: 'ran' }];

describe.skipIf(!TEST_DATABASE_URL)('the shared base data', () => {
  let drop: () => Promise<void> = async () => {};
  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => drop());
  beforeEach(async () => {
    vi.clearAllMocks();
    [main, busy, room] = ['aaaaaaa1', false, true];
    await db.deleteFrom('base_data').execute();
  });

  it('is made from the main branch, with how long each step took', async () => {
    buildBaseCopy.mockResolvedValueOnce({ made: true, steps });

    await makeBaseData({ app: 'web', by: 'ana', refresh: true });

    expect(buildBaseCopy).toHaveBeenCalledWith('/w/base-data-web', 'web', { sha: main, manifest: '{}', refresh: true });
    expect(await baseDataOf(REPO, 'web')).toMatchObject({ status: 'ready', sha: main, tried_sha: main, steps, requested_by: 'ana', error: null });
    expect(removeAppCheckout).toHaveBeenCalled();
    expect(release).toHaveBeenCalled();
  });

  it('a try that fails keeps the copy there was, and says why without its secrets', async () => {
    buildBaseCopy.mockResolvedValueOnce({ made: true, steps });
    await makeBaseData({ app: 'web' });
    main = 'bbbbbbb2';
    buildBaseCopy.mockRejectedValueOnce(Object.assign(new Error('falló el seed'), { output: 'postgres://u:clave@db/x no responde' }));

    await expect(makeBaseData({ app: 'web', refresh: true })).rejects.toThrow('falló el seed');

    const row = await baseDataOf(REPO, 'web');
    expect(row).toMatchObject({ status: 'failed', sha: 'aaaaaaa1', tried_sha: 'bbbbbbb2' });
    expect(row!.error).toContain('falló el seed');
    expect(row!.error).not.toContain('clave');
  });

  it('a preview without a copy asks for it, but not again on a commit where it failed', async () => {
    await wantBaseData('web');
    buildBaseCopy.mockRejectedValueOnce(new Error('falló'));
    await makeBaseData({ app: 'web' }).catch(() => {});
    await wantBaseData('web');
    const before = launchWorker.mock.calls.length;
    main = 'bbbbbbb2';
    await wantBaseData('web');

    expect(before).toBe(1);
    expect(launchWorker.mock.calls[1]).toEqual(['domains/runtime/base-worker', { repo: REPO, app: 'web' }]);
  });

  it('one at a time, and only when there is room for its stack', async () => {
    busy = true;
    await wantBaseData('web');
    const second = await makeBaseData({ app: 'web' });
    [busy, room] = [false, false];
    const noRoom = await makeBaseData({ app: 'web' });

    expect([second, noRoom]).toEqual([false, false]);
    expect(launchWorker).not.toHaveBeenCalled();
    expect(buildBaseCopy).not.toHaveBeenCalled();
    expect(await baseDataOf(REPO, 'web')).toBeUndefined();
  });

  it('says it is being prepared as soon as a person asks, and that it was cut when nobody is at it', async () => {
    await askBaseData(REPO, 'ana');

    const asked = await baseDataView();
    const later = await baseDataView(Date.now() + 10 * 60_000);
    busy = true;
    const working = await baseDataView(Date.now() + 10 * 60_000);
    busy = false;

    expect(launchWorker).toHaveBeenCalledWith('domains/runtime/base-worker', { repo: REPO, app: 'datos-base', by: 'ana', refresh: true });
    expect(asked).toMatchObject({ status: 'building', by: 'ana', copy: null });
    expect(later).toMatchObject({ status: 'failed', error: 'Se cortó antes de terminar.' });
    expect(working?.status).toBe('building');
  });

  it('tells a person there was no room for the one they asked for', async () => {
    await askBaseData(REPO, 'ana');
    room = false;

    await makeBaseData({ app: 'datos-base', by: 'ana', refresh: true });
    room = true;

    expect(await baseDataView()).toMatchObject({ status: 'failed', error: expect.stringContaining('No hubo lugar') });
  });
});
