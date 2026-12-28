import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.fn();
const services = { api: { build: { context: '/w' } }, worker: { build: { context: '/w' }, image: 'propia:1' }, db: { image: 'postgres' } };
vi.mock('@platform/host/host.js', () => ({
  host: () => ({ exec: (_: string, args: string[]) => exec(args), fs: { readFile: async () => JSON.stringify({ services }) } }),
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));

const { keepImages, pruneKeptImages } = await import('../app/images.js');

const state = { appName: 'web', project: 'ronin-app-northwind-shoppingcart-web-pr-7', instance: 'pr-7', processes: [], composeFile: '/s/compose.json' };

beforeEach(() => {
  exec.mockReset();
  exec.mockResolvedValue({ stdout: '' });
  vi.stubEnv('DOCKER_HOST', 'tcp://localhost:2376');
});
afterEach(() => vi.unstubAllEnvs());

describe('keepImages (#1566)', () => {
  it('tags the ones its stack built, for the app, and none with a name of its own', async () => {
    await keepImages(state, {});

    expect(exec.mock.calls.map(([args]) => args)).toEqual([
      ['tag', 'ronin-app-northwind-shoppingcart-web-pr-7-api', 'ronin-app-northwind-shoppingcart-web-api:kept'],
    ]);
  });

  it("keeps none with a person's variables, of the app's own project, nor on a Docker that isn't ronin's", async () => {
    await keepImages(state, { API_KEY: 'x' });
    await keepImages({ ...state, instance: undefined }, {});
    vi.stubEnv('DOCKER_HOST', '');
    await keepImages(state, {});

    expect(exec).not.toHaveBeenCalled();
  });

  it('never fails the app', async () => {
    exec.mockRejectedValue(new Error('No such image'));

    await expect(keepImages(state, {})).resolves.toBeUndefined();
  });
});

describe('pruneKeptImages', () => {
  it('removes the ones no preview tagged in a month, and no other image', async () => {
    const tagged: Record<string, string> = {
      'ronin-app-a-web-api:kept': '2026-11-01 10:00:00.1 +0000 UTC',
      'ronin-app-b-web-api:kept': '2026-12-20 10:00:00.1 +0000 UTC',
    };
    exec.mockImplementation(async (args: string[]) => {
      if (args[0] === 'images') return { stdout: [...Object.keys(tagged), 'ronin-app-a-web-pr-7-api:latest', 'postgres:16'].join('\n') };

      return { stdout: args[0] === 'image' ? tagged[args[2]!] : '' };
    });

    const removed = await pruneKeptImages(Date.parse('2026-12-28'));

    expect(removed).toBe(1);
    expect(exec.mock.calls.map(([args]) => args).filter(([command]) => command === 'rmi')).toEqual([['rmi', 'ronin-app-a-web-api:kept']]);
  });
});
