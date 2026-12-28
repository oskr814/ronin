import { beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.fn();
const files: Record<string, string> = {};
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: (...args: unknown[]) => exec(...args),
    stopGroup: async () => {},
    fs: {
      exists: async (path: string) => path in files,
      readFile: async (path: string) => {
        if (!(path in files)) throw new Error(`ENOENT ${path}`);
        return files[path];
      },
      rm: async () => {},
    },
  }),
}));
vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/wt' }),
}));

const { appDown } = await import('../app.js');

const stateOf = (state: object) => {
  files['/c/.ronin-app/state.json'] = JSON.stringify({ appName: 'web', processes: [], composeFile: '/c/compose.yml', ...state });
  files['/c/compose.yml'] = '';
};

const downArgs = () => exec.mock.calls.find(([file, args]) => file === 'docker' && args.includes('down'))![1];

beforeEach(() => {
  exec.mockReset();
  exec.mockResolvedValue({ stdout: '' });
  for (const key of Object.keys(files)) delete files[key];
});

describe('appDown', () => {
  it("takes an instance's images with it by name, once its stack is down, and no other (#730, #1566)", async () => {
    const project = 'ronin-app-northwind-shoppingcart-web-pr-1';
    stateOf({ project, instance: 'pr-1' });
    exec.mockImplementation(async (_: string, args: string[]) => ({
      stdout: args[0] === 'images' ? `ronin-app-northwind-shoppingcart-web-api:kept\n${project}-api:latest\n${project}2-api:latest\n` : '',
    }));

    await appDown('/c');

    const commands = exec.mock.calls.map(([, args]) => (args as string[]).filter((a) => ['down', 'images', 'rmi'].includes(a))[0]);
    expect(commands).toEqual(['down', 'images', 'rmi']);
    expect(exec.mock.calls.at(-1)![1]).toEqual(['rmi', `${project}-api:latest`]);
  });

  it("keeps the app's default project's images, for the next run to build from cache", async () => {
    stateOf({ project: 'ronin-app-northwind-shoppingcart-web' });

    await appDown('/c');

    expect(exec.mock.calls.map(([, args]) => args)).toEqual([downArgs()]);
    expect(downArgs()).not.toContain('--rmi');
  });
});
