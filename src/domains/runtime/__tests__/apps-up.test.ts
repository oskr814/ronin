import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppFile } from '@ui/app-file/types.js';
import { appsFor, foldersUsed, manifestWith, upAppsOf, type UpApp } from '../apps-up.js';
import { definitionsOf } from '../box/definition.js';

const app = (name: string, given: Partial<UpApp> = {}): UpApp => ({ name, path: `apps/${name}`, page: true, uses: [], ...given });
const APPS = [
  app('tienda', { needs: ['api'], uses: ['packages/ui'] }),
  app('panel', { needs: ['api-panel'], uses: ['packages/ui'] }),
  app('landing'),
  app('api', { page: false }),
  app('api-panel', { page: false }),
];
const marked = (apps: UpApp[], changed: string[]) => Object.fromEntries(appsFor(apps, changed).flatMap((c) => (c.on ? [[c.name, c.why]] : [])));

const FILE: AppFile = {
  apps: [
    { alias: 'tienda', path: 'apps/tienda', run: 'npm run tienda', url: 'http://localhost:3000', needs: ['api'] },
    { alias: 'panel', path: 'apps/panel', run: 'npm run panel', url: 'http://localhost:3001' },
    { alias: 'api', path: './apps/api/', run: 'npm run api', url: 'http://localhost:4000/health' },
  ],
};

describe('appsFor', () => {
  it('marks the app the change touches, not what it needs', () => {
    expect(marked(APPS, ['apps/tienda/src/a.tsx'])).toEqual({ tienda: 'la cambia el pull request' });
    expect(marked(APPS, ['apps/tienda/a.ts', 'apps/panel/b.ts'])).toEqual({ tienda: 'la cambia el pull request', panel: 'la cambia el pull request' });
  });

  it('an API that changes brings the pages that use it, unless one that changes already does', () => {
    expect(marked(APPS, ['apps/api/src/a.ts'])).toEqual({ tienda: 'usa api, que cambia', api: 'la cambia el pull request' });
    expect(marked([...APPS, app('app-movil', { needs: ['api'] })], ['apps/api/a.ts', 'apps/tienda/b.ts'])).toEqual({
      tienda: 'la cambia el pull request',
      api: 'la cambia el pull request',
    });
  });

  it('a shared package brings the apps that depend on it', () => {
    expect(marked(APPS, ['packages/ui/button.tsx'])).toEqual({ tienda: 'usa packages/ui, que cambia', panel: 'usa packages/ui, que cambia' });
  });

  it('a change that is none of theirs brings the first page', () => {
    expect(marked([APPS[3]!, ...APPS.slice(0, 2)], ['docs/a.md'])).toEqual({ tienda: 'la primera: el pull request no cambia ninguna' });
  });

  it('one without a folder is touched by any change', () => {
    expect(Object.keys(marked([app('web', { path: '', needs: ['api'] }), APPS[3]!], ['docs/a.md']))).toEqual(['web']);
  });

  it('brings only the one that changes when they say they need none', () => {
    const apart = [app('tienda', { needs: [] }), app('panel')];

    expect(Object.keys(marked(apart, ['apps/panel/a.ts']))).toEqual(['panel']);
  });

  it('brings them all, with no reason, until the manifest says what they need', () => {
    const loose = APPS.map(({ needs: _, ...a }) => a);

    const choices = appsFor(loose, ['apps/tienda/a.ts']);

    expect(choices).toEqual(loose.map(({ name }) => ({ name, on: true })));
  });
});

describe('foldersUsed', () => {
  it('follows the packages of the repo, once each, and leaves out the rest', () => {
    const packages = [
      { dir: '', name: 'northwind', deps: ['@n/ui'] },
      { dir: 'apps/tienda', name: 'tienda', deps: ['@n/ui', 'react'] },
      { dir: 'packages/ui', name: '@n/ui', deps: ['@n/tokens'] },
      { dir: 'packages/tokens', name: '@n/tokens', deps: ['@n/ui'] },
      { dir: 'packages/db', name: '@n/db', deps: [] },
    ];

    expect(foldersUsed('apps/tienda', packages)).toEqual(['packages/ui', 'packages/tokens']);
    expect(foldersUsed('apps/python', packages)).toEqual([]);
  });
});

describe('upAppsOf', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads the packages from the commit, not from the checkout', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ronin-apps-up-'));
    const write = (file: string, content: unknown) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), JSON.stringify(content, null, 2));
    };
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q');
    write('package.json', { name: 'northwind' });
    write('apps/tienda/package.json', { name: 'tienda', dependencies: { '@n/ui': 'workspace:*' } });
    write('packages/ui/package.json', { name: '@n/ui' });
    git('add', '.');
    git('commit', '-qm', 'uno');
    const sha = git('rev-parse', 'HEAD');
    write('apps/tienda/package.json', { name: 'tienda' });

    const apps = await upAppsOf(FILE, dir, sha);

    expect(apps).toEqual([
      { name: 'tienda', path: 'apps/tienda', needs: ['api'], page: true, uses: ['packages/ui'] },
      { name: 'panel', path: 'apps/panel', page: true, uses: [] },
      { name: 'api', path: 'apps/api', page: false, uses: [] },
    ]);
    expect((await upAppsOf(FILE, dir, 'no-existe'))[0]!.uses).toEqual([]);
  });
});

describe('manifestWith', () => {
  const names = (raw: string) => Object.keys(definitionsOf(JSON.parse(raw) as AppFile));
  const ports = (raw: string) => Object.values(definitionsOf(JSON.parse(raw) as AppFile))[0]!.box.ports;

  it('keeps the chosen ones and what they need, which come up together', () => {
    const one = manifestWith(JSON.stringify(FILE), ['tienda']);
    const two = manifestWith(JSON.stringify(FILE), ['tienda', 'panel']);

    expect(names(one)).toEqual(['tienda', 'api']);
    expect(ports(one)).toEqual([3000, 4000]);
    expect(ports(two)).toEqual([3000, 3001, 4000]);
  });

  it('leaves out the ones not chosen when they say they need none', () => {
    const raw = JSON.stringify({ apps: FILE.apps.slice(0, 2).map((a) => ({ ...a, needs: [] })) });

    expect(names(manifestWith(raw, ['panel']))).toEqual(['panel']);
    expect(ports(manifestWith(raw, ['tienda', 'panel']))).toEqual([3000, 3001]);
  });

  it('is the same text without a choice, or with all of them and no needs', () => {
    const raw = JSON.stringify({ apps: FILE.apps.map(({ needs: _, ...rest }) => rest) }, null, 2);

    expect(manifestWith(JSON.stringify(FILE), undefined)).toBe(JSON.stringify(FILE));
    expect(manifestWith(raw, ['tienda', 'panel', 'api'])).toBe(raw);
    expect(names(manifestWith(raw, ['panel']))).toEqual(['panel']);
  });
});

describe('definitionsOf with needs', () => {
  it('each app comes up with what it needs, and with all when none says', () => {
    const own = definitionsOf(FILE);
    const all = definitionsOf({ apps: FILE.apps.map(({ needs: _, ...rest }) => rest) });

    expect([own.tienda!.box.ports, own.panel!.box.ports, own.api!.path]).toEqual([[3000, 4000], [3001], 'apps/api']);
    expect(all.panel!.box.ports).toEqual([3000, 3001, 4000]);
  });
});
