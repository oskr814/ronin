import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fsp from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
const repo = { productRepo: 'acme/tienda', productRepoPath: '/repo', worktreeBasePath: '/wt' };
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => repo }));
let nextPort = 41000;
const leasedCloneAt = vi.fn();
const removeWorktreeDir = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({
  getFreePort: async () => nextPort++,
  leasedCloneAt: (...args: unknown[]) => leasedCloneAt(...args),
  removeWorktreeDir: (...args: unknown[]) => removeWorktreeDir(...args),
}));
// The leases themselves are agent-user.test.ts's: here, who holds which
// checkout.
const leases = new Map<string, object>();
const releaseCheckout = vi.fn(async (dir: string) => {
  leases.delete(dir);
});
vi.mock('@platform/agents/agent-user.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  agentUsersOn: () => true,
  checkoutLease: async (dir: string) => leases.get(dir) ?? null,
  releaseCheckout: (dir: string) => releaseCheckout(dir),
}));

const exec = vi.fn();
const runLogged = vi.fn();
const startLogged = vi.fn();
const stopGroup = vi.fn();
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    fs: {
      readFile: (path: string, encoding?: 'utf8') => fsp.readFile(path, encoding ?? null),
      writeFile: (path: string, data: string) => fsp.writeFile(path, data),
      appendFile: (path: string, data: string) => fsp.appendFile(path, data),
      mkdir: async (path: string, opts?: { recursive?: boolean; mode?: number }) => {
        await fsp.mkdir(path, opts);
      },
      rm: (path: string, opts?: { recursive?: boolean; force?: boolean }) => fsp.rm(path, opts),
      exists: (path: string) =>
        fsp.access(path).then(
          () => true,
          () => false,
        ),
    },
    exec: (...args: unknown[]) => exec(...args),
    runLogged: (...args: unknown[]) => runLogged(...args),
    startLogged: (...args: unknown[]) => startLogged(...args),
    stopGroup: (...args: unknown[]) => stopGroup(...args),
  }),
}));

// A box is a container: here, only its name.
vi.mock('@domains/runtime/box/box.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  makeBox: async (_dir: string, _stateDir: string, state: { box?: string }) => {
    state.box = 'caja';
  },
}));

const { appDown, appRerun, appUp, checkoutAgent, ensureAppWorktree, removeAppCheckout, removeAppState, stepsToResume } =
  await import('@domains/runtime/app.js');

const FILE = {
  compose: { file: 'compose.dev.yml' },
  install: [{ run: 'pnpm install' }],
  commands: [{ run: 'pnpm seed', data: true }],
  apps: [{ run: 'cd apps/tienda && vite', url: 'http://localhost:5173', alias: 'tienda' }],
};
const manifest = JSON.stringify(FILE);

const agent = { name: 'agent-acme', uid: 1600, gid: 1700, home: '/home/agent-acme' };

let worktrees: string;
let dir: string;
beforeEach(async () => {
  vi.clearAllMocks();
  leases.clear();
  worktrees = await mkdtemp(join(tmpdir(), 'ronin-app-'));
  repo.worktreeBasePath = worktrees;
  dir = join(worktrees, 'agent-prototype-portal-p-3');
  await fsp.mkdir(dir);
  exec.mockResolvedValue({ stdout: JSON.stringify({ services: { db: { image: 'postgres' } } }), stderr: '' });
  startLogged.mockReturnValue(4242);
  vi.stubGlobal('fetch', async () => ({ status: 200 }));
  vi.stubEnv('ANTHROPIC_API_KEY', 'secreto');
  return () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  };
});

describe('the services the manifest asks for (#1565)', () => {
  const withServices = (names: string[]) => JSON.stringify({ ...FILE, compose: { ...FILE.compose, services: names.map((name) => ({ name })) } });
  const written = async () =>
    Object.keys(JSON.parse(await fsp.readFile(join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3', 'compose.json'), 'utf8')).services);

  beforeEach(() => {
    const services = {
      db: { image: 'postgres' },
      api: { build: { context: dir }, depends_on: { db: { condition: 'service_healthy' } } },
      web: { build: { context: dir }, depends_on: { api: { condition: 'service_started' } } },
      mail: { image: 'mailpit' },
    };
    exec.mockResolvedValue({ stdout: JSON.stringify({ services }), stderr: '' });
  });

  it('are the only ones in the file it runs, with what they depend on', async () => {
    await appUp(dir, 'tienda', { manifest: withServices(['api']), as: agent });

    expect(await written()).toEqual(['db', 'api']);
  });

  it('are all of them when it says nothing', async () => {
    await appUp(dir, 'tienda', { manifest, as: agent });

    expect(await written()).toEqual(['db', 'api', 'web', 'mail']);
  });

  it('must be in the compose', async () => {
    await expect(appUp(dir, 'tienda', { manifest: withServices(['cola']), as: agent })).rejects.toThrow(/no tiene el servicio "cola"; tiene: db, api/);
  });
});

describe("an app on the agent's checkout", () => {
  it('keeps its state out of the checkout, where the agent cannot write it', async () => {
    const session = await appUp(dir, 'tienda', { manifest, as: agent });
    const outside = join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3');
    expect(session.stateDir).toBe(outside);
    expect(JSON.parse(await fsp.readFile(join(outside, 'state.json'), 'utf8'))).toMatchObject({ processes: [{ name: 'tienda', pid: 4242 }], as: agent });
    expect((await fsp.stat(outside)).mode & 0o777).toBe(0o700);
    expect(
      await fsp.access(join(dir, '.ronin-app')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    // ronin runs no git in it.
    expect(exec.mock.calls.filter(([file]) => file === 'git')).toEqual([]);
  });

  it("runs the app's code in its box as the agent, with nothing of ronin's environment", async () => {
    await appUp(dir, 'tienda', { manifest, as: agent });

    const installed = runLogged.mock.calls.find(([command]) => command.includes('pnpm install'))!;
    const started = startLogged.mock.calls[0]!;
    for (const [command, { env }] of [installed, started]) {
      expect(command).toContain(`'docker' 'exec' '-w' '${dir}' '-u' '1600:1700'`);
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    }
  });

  it("gives a person's variables to its processes and its stack, and writes none of their values (#1162)", async () => {
    // Arrange
    const value = 'valor-reconocible-7f3a9';
    exec.mockImplementation(async (_file: string, args: string[], opts: { env: Record<string, string> }) => ({
      stdout: args.includes('config') ? JSON.stringify({ services: { api: { build: { context: dir }, environment: { KEY: opts.env.API_TOKEN } } } }) : '',
      stderr: '',
    }));

    // Act
    await appUp(dir, 'tienda', { manifest, as: agent, vars: { API_TOKEN: value } });

    // Assert
    const ran = [...runLogged.mock.calls, ...startLogged.mock.calls];
    expect(ran).toHaveLength(4);
    for (const [, { env }] of ran) expect(env).toMatchObject({ RONIN_APP_VAR_API_TOKEN: value });
    const outside = join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3');
    const written = await Promise.all((await fsp.readdir(outside)).map((name) => fsp.readFile(join(outside, name), 'utf8')));
    expect(written.join()).not.toContain(value);
    expect(written.join()).toContain('${RONIN_APP_VAR_API_TOKEN-}');
    expect(JSON.stringify([exec.mock.calls, ran.map(([command]) => command)])).not.toContain(value);
  });

  it('runs again on the same ports with other variables', async () => {
    // Arrange
    exec.mockResolvedValue({
      stdout: JSON.stringify({ services: { api: { build: { context: dir }, ports: [{ target: 80, published: '80' }] } } }),
      stderr: '',
    });
    const session = await appUp(dir, 'tienda', { manifest, as: agent, vars: { OLD: 'anterior' } });

    // Act
    const again = await appRerun(dir, session.app, stepsToResume(session.app, []), { NEW: 'nuevo-valor' });

    // Assert
    const compose = JSON.parse(await fsp.readFile(join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3', 'compose.json'), 'utf8'));
    expect(compose.services.api.environment).toEqual({ NEW: '${RONIN_APP_VAR_NEW-}' });
    expect(again.ctx.port).toEqual(session.ctx.port);
    expect(stopGroup).toHaveBeenCalledWith(4242);
    expect(startLogged.mock.calls.at(-1)![1].env).toMatchObject({ RONIN_APP_VAR_NEW: 'nuevo-valor' });
    expect(startLogged.mock.calls.at(-1)![1].env.RONIN_APP_VAR_OLD).toBeUndefined();
  });

  it('tells how long each step took, and the wait for its URL', async () => {
    const session = await appUp(dir, 'tienda', { manifest, as: agent });

    const steps = session.steps?.map(({ step, outcome }) => [step, outcome]);

    expect(steps).toEqual([
      ['compose', 'ran'],
      ['pnpm install', 'ran'],
      ['pnpm seed', 'ran'],
      ['tienda', 'ran'],
      ['tienda responde', 'ran'],
      ['baseUrl', 'ran'],
    ]);
    expect(session.steps?.every((s) => s.ms >= 0)).toBe(true);
  });

  it('does not bring up a stack that reaches beyond the checkout', async () => {
    exec.mockResolvedValue({ stdout: JSON.stringify({ services: { db: { image: 'postgres', volumes: [{ type: 'bind', source: '/data' }] } } }), stderr: '' });
    await expect(appUp(dir, 'tienda', { manifest, as: agent })).rejects.toThrow('db: monta /data, fuera del checkout');
    expect(runLogged).not.toHaveBeenCalled();
  });

  it('never reads a state the agent left in the checkout', async () => {
    await appUp(dir, 'tienda', { manifest, as: agent });
    await fsp.mkdir(join(dir, '.ronin-app'));
    await fsp.writeFile(join(dir, '.ronin-app', 'state.json'), JSON.stringify({ appName: 'tienda', project: 'otro', processes: [{ name: 'x', pid: 1 }] }));

    await appDown(dir);

    expect(stopGroup.mock.calls).toEqual([[4242]]);
    expect(exec).toHaveBeenCalledWith(
      'docker',
      [
        'compose',
        '-p',
        'ronin-app-acme-tienda-tienda',
        '-f',
        join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3', 'compose.json'),
        'down',
        '--volumes',
        '--remove-orphans',
      ],
      expect.anything(),
    );

    await removeAppState(dir);
    expect(
      await fsp.access(join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });
});

describe("an app checkout's own user", () => {
  const clone = async (path: string) => {
    await fsp.mkdir(join(path, '.git'), { recursive: true });
    await fsp.writeFile(join(path, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  };

  it('is the lease that holds the checkout, and nothing runs in a clone no lease holds', async () => {
    const leased = join(worktrees, 'app-tienda');
    await clone(leased);
    leases.set(leased, agent);
    const orphan = join(worktrees, 'preview-pr-7');
    await clone(orphan);

    const owner = await checkoutAgent(leased);
    const ronins = await checkoutAgent(dir);

    expect(owner).toBe(agent);
    expect(ronins).toBeNull();
    await expect(checkoutAgent(orphan)).rejects.toThrow('sin usuario');
  });

  it('goes with the checkout', async () => {
    await clone(dir);
    leases.set(dir, agent);

    await removeAppCheckout(dir, 'stopPreview');

    expect(
      await fsp.access(dir).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(releaseCheckout).toHaveBeenCalledWith(dir);
  });

  it("clones an exploration's app with a user of its own, and moves it with that user's git the next time", async () => {
    exec.mockResolvedValue({ stdout: 'abc123\n', stderr: '' });
    const app = join(worktrees, 'app-tienda');
    leasedCloneAt.mockImplementation(async (path: string) => {
      await clone(path);
      leases.set(path, agent);
      return agent;
    });

    await ensureAppWorktree('tienda');
    await ensureAppWorktree('tienda');

    expect(leasedCloneAt.mock.calls).toEqual([[app, 'abc123', 'app tienda']]);
    expect(exec).toHaveBeenCalledWith('git', ['checkout', '--detach', '--force', 'abc123'], expect.objectContaining({ cwd: app, uid: 1600, gid: 1700 }));
  });

  it('makes a clone no lease holds again, with a new user', async () => {
    exec.mockResolvedValue({ stdout: 'abc123\n', stderr: '' });
    const app = join(worktrees, 'app-tienda');
    await clone(app);
    await fsp.writeFile(join(app, '.git', 'hooks'), 'de antes');
    leasedCloneAt.mockImplementation(async (path: string) => {
      await fsp.mkdir(path, { recursive: true });
      return agent;
    });

    await ensureAppWorktree('tienda');

    expect(leasedCloneAt).toHaveBeenCalledWith(app, 'abc123', 'app tienda');
    expect(
      await fsp.access(join(app, '.git')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(exec.mock.calls.filter(([file, args]) => file === 'git' && args[0] === 'checkout')).toEqual([]);
  });
});
