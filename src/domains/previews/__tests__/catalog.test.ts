import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@platform/config/config.js', () => ({ config: {} }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', worktreeBasePath: '/w' }) }));
vi.mock('@platform/agents/agent-user.js', () => ({ agentUsersOn: () => true }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ fs: { mkdir: async () => {}, rm: async () => {}, readFile: async () => 'clientes: 8' } }) }));
const lock = { acquire: vi.fn(async () => true), release: vi.fn(async () => {}) };
vi.mock('@platform/workers/worktree-lock.js', () => ({ worktreeLock: () => lock }));
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));
const snapshotStack = vi.fn();
vi.mock('@domains/runtime/app.js', () => ({ snapshotStack: () => snapshotStack() }));
vi.mock('@domains/runtime/services.js', () => ({ stackApp: () => 'copy' }));
const readSeedCatalog = vi.fn();
const saveSeedCatalog = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../seed-catalog.js', () => ({
  parseSeedCatalog: (t: string) => t,
  readSeedCatalog: () => readSeedCatalog(),
  saveSeedCatalog: (...args: unknown[]) => saveSeedCatalog(...args),
  seedCatalogPath: async () => '/data/abc.yaml',
}));

const { seedCatalog } = await import('../preview/catalog.js');
const { runLater } = await import('../preview/later.js');

const session = { appName: 'web', app: { path: '.', users: [] }, dir: '/w/workshop' } as never;
const here = async () => ({ baseUrl: 'http://x', services: '', app: 'preview' as never });
const close = vi.fn(async () => {});
const get = () => seedCatalog(7, 'abc1234', session, here);

beforeEach(() => {
  vi.clearAllMocks();
  readSeedCatalog.mockResolvedValue(null);
  snapshotStack.mockResolvedValue(async () => ({ args: [], services: ['db'], dir: '/w', close }));
});

describe('seedCatalog (#1566)', () => {
  it('with a copy of the data, makes nobody wait: it is written later, from the copy', async () => {
    const catalog = await get();
    const ranBefore = runAgentTask.mock.calls.length;
    await runLater();

    expect(catalog).toBeNull();
    expect(ranBefore).toBe(0);
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({
      app: 'copy',
      apart: { services: ['db'], clone: { sha: 'abc1234', dir: '/w/agent-seed-catalog-web-abc' } },
    });
    expect(saveSeedCatalog).toHaveBeenCalledWith('/data/abc.yaml', 'clientes: 8', expect.any(String));
    expect(close).toHaveBeenCalledTimes(1);
    expect(lock.release).toHaveBeenCalledTimes(1);
  });

  it('without a copy, writes it now, on the preview', async () => {
    snapshotStack.mockResolvedValue(null);

    const catalog = await get();

    expect(catalog).toBe('clientes: 8');
    expect(runAgentTask.mock.calls[0][0]).toMatchObject({ app: 'preview', baseUrl: 'http://x' });
  });

  it('leaves it to another preview that is already writing it, or that just did', async () => {
    lock.acquire.mockResolvedValueOnce(false);
    await get();
    await runLater();
    await get();
    readSeedCatalog.mockResolvedValue('clientes: 8');
    await runLater();

    expect(runAgentTask).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('takes the copy down and frees the lock when the agent fails, without failing', async () => {
    runAgentTask.mockRejectedValueOnce(new Error('sin cuota'));

    await get();
    await runLater();

    expect(saveSeedCatalog).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(lock.release).toHaveBeenCalledTimes(1);
  });
});
