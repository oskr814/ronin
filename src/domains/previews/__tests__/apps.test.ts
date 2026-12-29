import { beforeEach, describe, expect, it, vi } from 'vitest';

// Which apps a preview brings up (#1586). Invented data.
vi.mock('@platform/agents/repo-context.js', async (original) => ({ ...(await original<object>()), activeRepo: () => ({ productRepoPath: '/no-existe' }) }));

const { chooseApps, pagesOf } = await import('../preview/apps.js');

const RAW = JSON.stringify({
  apps: [
    { alias: 'tienda', path: 'apps/tienda', run: 'npm run tienda', url: 'http://localhost:3000', needs: ['api'] },
    { alias: 'panel', path: 'apps/panel', run: 'npm run panel', url: 'http://localhost:3001', needs: ['api'] },
    { alias: 'api', path: 'apps/api', run: 'npm run api', url: 'http://localhost:4000/health' },
  ],
});
const up = (manifest: string) => (JSON.parse(manifest) as { apps: Array<{ alias: string }> }).apps.map((app) => app.alias);

beforeEach(() => vi.clearAllMocks());

describe('chooseApps', () => {
  it('brings up what the change touches with what it needs, and opens it', async () => {
    const got = await chooseApps(RAW, undefined, ['apps/panel/a.ts'], 'abc');

    expect(got).toMatchObject({ appName: 'panel', chosen: ['panel'] });
    expect(up(got.manifest)).toEqual(['panel', 'api']);
  });

  it('what the person names wins over the change', async () => {
    const got = await chooseApps(RAW, 'tienda un cliente nuevo', ['apps/panel/a.ts'], 'abc');

    expect(got).toMatchObject({ appName: 'tienda', chosen: ['tienda'], instruction: 'un cliente nuevo' });
    expect(up(got.manifest)).toEqual(['tienda', 'api']);
  });

  it('brings them all up without needs, and opens the one that changes', async () => {
    const loose = RAW.replaceAll(',"needs":["api"]', '');

    const got = await chooseApps(loose, undefined, ['apps/panel/a.ts', 'packages/ui/b.ts'], 'abc');

    expect(got).toMatchObject({ appName: 'panel', chosen: ['tienda', 'panel', 'api'], manifest: loose });
  });

  it('an API alone is what opens when it is all that was asked', async () => {
    const got = await chooseApps(RAW, 'api', [], 'abc');

    expect(got).toMatchObject({ appName: 'api', chosen: ['api'] });
  });

  it('says what is wrong with a manifest', async () => {
    await expect(chooseApps('{"apps":[]}', undefined, [], 'abc')).rejects.toThrow(/Falta al menos una aplicación/);
  });
});

describe('pagesOf', () => {
  const ctx = {
    port: { 3000: 51000, 3001: 51001, 4000: 51002 },
    publicPorts: { 51000: 20000, 51001: 20001 },
    publicHost: 'preview.localhost',
    publicScheme: 'http',
  };

  it('has each page with its URL, the one that opens first, and none when there is one', async () => {
    const both = await chooseApps(RAW, 'tienda, panel', [], 'abc');
    const one = await chooseApps(RAW, 'tienda', [], 'abc');

    const pages = pagesOf(both.manifest, 'panel', ctx as never);

    expect(pages.map((page) => page.name)).toEqual(['panel', 'tienda']);
    expect(pages[0]!.url).toContain(':20001');
    expect(pagesOf(one.manifest, 'tienda', ctx as never)).toEqual([]);
  });
});
