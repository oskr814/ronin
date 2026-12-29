import { afterEach, describe, it, expect, vi } from 'vitest';

vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/wt' }),
}));

import { appEnv, appProjectName, rewriteComposeConfig } from '@domains/runtime/app.js';
import { onlyServices, quickHealth } from '../app/env.js';
import { waitForUrl } from '../app/steps.js';

const resolved = {
  name: 'app-probe',
  services: {
    web: {
      container_name: 'web',
      image: 'api',
      ports: [{ mode: 'ingress', target: 80, published: '5000', protocol: 'tcp' }],
    },
    postgres: {
      container_name: 'postgres-ecommerce',
      image: 'postgres:16',
      ports: [{ mode: 'ingress', target: 5432, published: '5434', protocol: 'tcp' }],
    },
    worker: { image: 'worker' },
  },
  volumes: { data: { name: 'app-probe_data' } },
};

describe('onlyServices', () => {
  it('keeps what they need at any depth, the image they are built from too, and ends on a cycle', () => {
    const services = {
      web: { depends_on: { api: {} } },
      api: { build: { additional_contexts: { base: 'service:base', docs: './docs' } }, depends_on: { db: {} } },
      base: {},
      db: { depends_on: { api: {} } },
      mail: {},
    };

    const { services: kept, volumes } = onlyServices({ services, volumes: { datos: {} } }, ['web']);

    expect(Object.keys(kept)).toEqual(['web', 'api', 'base', 'db']);
    expect(volumes).toEqual({ datos: {} });
  });
});

describe('quickHealth (#1566)', () => {
  it('looks closely at a service while it starts, and leaves what its compose sets', () => {
    const test = ['CMD', 'pg_isready'];
    const services = {
      db: { image: 'postgres', healthcheck: { test, interval: '10s' } },
      slow: { healthcheck: { test, start_period: '2m0s' } },
      set: { healthcheck: { test, start_interval: '3s' } },
      off: { healthcheck: { disable: true } },
      web: { image: 'web' },
    };

    const { services: out } = quickHealth({ services });

    expect(out.db).toEqual({ image: 'postgres', healthcheck: { test, interval: '10s', start_period: '30s', start_interval: '500ms' } });
    expect(out.slow.healthcheck).toEqual({ test, start_period: '2m0s', start_interval: '500ms' });
    expect([out.set, out.off, out.web]).toEqual([services.set, services.off, services.web]);
  });
});

describe('waitForUrl', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks often while nothing listens, and less once it answers with an error (#1566)', async () => {
    vi.useFakeTimers();
    const asked: number[] = [];
    const started = Date.now();
    const answers = [new Error('fetch failed'), new Error('fetch failed'), { status: 503 }, { status: 200 }];
    vi.stubGlobal('fetch', async () => {
      asked.push(Date.now() - started);
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;

      return answer;
    });

    const waiting = waitForUrl('http://x', 60_000);
    await vi.runAllTimersAsync();
    await waiting;

    expect(asked).toEqual([0, 200, 400, 2_400]);
  });

  it('takes a redirect to an address nobody publishes yet as an answer', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);

      return new Response(null, { status: 303, headers: { location: 'https://pedidos.example.com:20001/web' } });
    });

    await waitForUrl('http://127.0.0.1:4000', 1_000);

    expect(asked).toEqual(['http://127.0.0.1:4000']);
  });

  it('follows a redirect within the app, and waits while where it goes fails', async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    const logins = [500, 200];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(new URL(url).pathname);

      return url.endsWith('/login') ? new Response(null, { status: logins.shift()! }) : new Response(null, { status: 307, headers: { location: '/login' } });
    });

    const waiting = waitForUrl('http://127.0.0.1:4000', 60_000);
    await vi.runAllTimersAsync();
    await waiting;

    expect(asked).toEqual(['/', '/login', '/', '/login']);
  });

  it('ends on a page that redirects to itself', async () => {
    const fetched = vi.fn(async () => new Response(null, { status: 302, headers: { location: '/' } }));
    vi.stubGlobal('fetch', fetched);

    await waitForUrl('http://127.0.0.1:4000', 1_000);

    expect(fetched).toHaveBeenCalledTimes(11);
  });
});

describe('rewriteComposeConfig', () => {
  it('remaps every published port to a free one on localhost and reports it', async () => {
    let next = 40000;
    const { config, ports } = await rewriteComposeConfig(resolved, async () => next++);
    expect(config.services.web.ports).toEqual([{ mode: 'ingress', target: 80, published: '40000', protocol: 'tcp', host_ip: '127.0.0.1' }]);
    expect(config.services.postgres.ports[0].published).toBe('40001');
    expect(ports).toEqual({ web: { '80': 40000 }, postgres: { '5432': 40001 } });
  });

  it('drops fixed container names and the project name', async () => {
    const { config } = await rewriteComposeConfig(resolved, async () => 1);
    expect(config.services.web.container_name).toBeUndefined();
    expect(config.services.postgres.container_name).toBeUndefined();
    expect(config.name).toBeUndefined();
  });

  it('leaves services without ports and the rest of the file untouched', async () => {
    const { config } = await rewriteComposeConfig(resolved, async () => 1);
    expect(config.services.worker).toEqual({ image: 'worker' });
    expect(config.volumes).toEqual(resolved.volumes);
  });
});

describe('appProjectName', () => {
  it('is stable per repo and app, and a valid compose project name', () => {
    expect(appProjectName('backoffice')).toBe('ronin-app-northwind-shoppingcart-backoffice');
    expect(appProjectName('Back Office!')).toBe('ronin-app-northwind-shoppingcart-back-office-');
  });
});

describe('appEnv', () => {
  it("passes only what an app and docker's CLI need, none of ronin's settings, runs as CI so pnpm never waits on a question, and marks its processes as the app's", () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('RONIN_GITHUB_TOKEN', 'secreto');
    vi.stubEnv('DASHBOARD_SESSION_SECRET', 'otro-secreto');
    vi.stubEnv('DOCKER_HOST', 'tcp://localhost:2376');

    const env = appEnv({ PORT: '4000' });

    expect(env.NODE_ENV).toBeUndefined();
    expect(env.RONIN_GITHUB_TOKEN).toBeUndefined();
    expect(env.DASHBOARD_SESSION_SECRET).toBeUndefined();
    expect(env).toMatchObject({ CI: 'true', RONIN_APP_PROCESS: '1', PORT: '4000', DOCKER_HOST: 'tcp://localhost:2376' });
    vi.unstubAllEnvs();
  });
});
