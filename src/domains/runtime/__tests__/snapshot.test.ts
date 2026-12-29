import { beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.fn();
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: (...args: unknown[]) => exec(...args),
  }),
}));
vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/wt' }),
}));
vi.mock('@platform/logger.js', () => ({ log: { info: () => {}, error: () => {} } }));

const { pruneSnapshots } = await import('../app/snapshot.js');

interface FakeVolume {
  Name: string;
  Labels: Record<string, string>;
}

let volumes: FakeVolume[];

function fakeDocker(args: string[]): { stdout: string } {
  if (args[0] === 'volume' && args[1] === 'ls') {
    const filter = args[args.length - 1].replace(/^label=/, '');
    const [label, value] = filter.split('=');
    return {
      stdout: volumes
        .filter((v) => label in v.Labels && (value === undefined || v.Labels[label] === value))
        .map((v) => `${v.Name}\n`)
        .join(''),
    };
  }
  if (args[0] === 'volume' && args[1] === 'inspect') return { stdout: JSON.stringify(volumes.filter((v) => args.includes(v.Name))) };
  if (args[0] === 'volume' && args[1] === 'rm') volumes = volumes.filter((v) => v.Name !== args[2]);
  return { stdout: '' };
}

beforeEach(() => {
  volumes = [];
  exec.mockReset();
  exec.mockImplementation(async (_file: string, args: string[]) => fakeDocker(args));
});

describe('pruneSnapshots', () => {
  it('keeps the two newest whole copies of each app, and an unfinished one only while it can still be saving', async () => {
    const now = Date.parse('2026-12-15T12:00:00.000Z');
    const copy = (of: string, key: string, created: string, complete: boolean) => {
      const labels = { 'ronin.snapshot': of, 'ronin.snapshot.key': key, 'ronin.snapshot.created': created };
      volumes.push({ Name: `${of}-${key}-db-0`, Labels: labels });
      if (complete) volumes.push({ Name: `${of}-${key}-ok`, Labels: { ...labels, 'ronin.snapshot.complete': '1' } });
    };
    copy('web', 'k1', '2026-12-10T00:00:00.000Z', true);
    copy('web', 'k2', '2026-12-12T00:00:00.000Z', true);
    copy('web', 'k3', '2026-12-14T00:00:00.000Z', true);
    copy('web', 'k4', '2026-12-15T11:50:00.000Z', false);
    copy('web', 'k5', '2026-12-15T08:00:00.000Z', false);
    copy('admin', 'k6', '2026-12-01T00:00:00.000Z', true);

    const removed = await pruneSnapshots(undefined, now);

    expect(removed).toBe(2);
    expect(volumes.map((v) => v.Name)).toEqual(['web-k2-db-0', 'web-k2-ok', 'web-k3-db-0', 'web-k3-ok', 'web-k4-db-0', 'admin-k6-db-0', 'admin-k6-ok']);
  });
});
