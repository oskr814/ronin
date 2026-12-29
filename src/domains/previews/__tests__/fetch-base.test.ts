import { beforeEach, describe, expect, it, vi } from 'vitest';

// Asking origin once for a preview (#1586).
const exec = vi.fn();
let repo = '/repos/uno';
vi.mock('@platform/host/host.js', () => ({ host: () => ({ exec }) }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepoPath: repo }) }));

const { fetchBase, noteFetched } = await import('../preview/fetch-base.js');
const T = 1_000_000;

describe('fetchBase', () => {
  beforeEach(() => {
    exec.mockReset();
    exec.mockResolvedValue({ stdout: '' });
  });

  it('brings the base once for what comes right after, and again later', async () => {
    // Arrange
    repo = '/repos/uno';

    // Act
    await fetchBase('main', T);
    await fetchBase('main', T + 5_000);
    await fetchBase('main', T + 61_000);

    // Assert
    expect(exec.mock.calls.map(([, args]) => args)).toEqual([
      ['fetch', 'origin', 'main'],
      ['fetch', 'origin', 'main'],
    ]);
  });

  it('asks for nothing when all of origin was just brought, only in that repository', async () => {
    // Arrange
    repo = '/repos/dos';
    noteFetched(T);

    // Act
    await fetchBase('main', T + 1_000);
    repo = '/repos/tres';
    await fetchBase('main', T + 1_000);

    // Assert
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0]![2]).toEqual({ cwd: '/repos/tres' });
  });

  it('asks again after one that failed', async () => {
    // Arrange
    repo = '/repos/cuatro';
    exec.mockRejectedValueOnce(new Error('sin red'));

    // Act
    const first = fetchBase('main', T);
    await expect(first).rejects.toThrow('sin red');
    await fetchBase('main', T + 1_000);

    // Assert
    expect(exec).toHaveBeenCalledTimes(2);
  });
});
