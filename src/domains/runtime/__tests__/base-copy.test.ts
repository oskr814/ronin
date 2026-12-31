import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppStep } from '../types.js';

// The base data an app's previews share (#1586), against a Docker made up.

const exec = vi.fn();
vi.mock('@platform/host/host.js', () => ({ host: () => ({ exec: (...args: unknown[]) => exec(...args), runLogged: async () => {} }) }));
vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo' }) }));
vi.mock('@platform/logger.js', () => ({ log: { info: () => {}, error: () => {} } }));

const { baseCopy, baseKey, emptyData, saveBaseCopy, seedsChanged } = await import('../app/base-copy.js');

const DATA: AppStep = { compose: 'up' };
const SEED: AppStep = { name: 'seed', run: 'npm run db:setup', data: true };
const run = {
  appName: 'web',
  dir: '/c',
  state: { appName: 'web', project: 'p', composeFile: '/s/compose.json', processes: [] },
  logFile: '/s/up.log',
  sha: 'pr',
};

const TREES: Record<string, string> = {
  main: '100644 blob a1\tdb/migrations/001.sql\n',
  pr: '100644 blob a1\tdb/migrations/001.sql\n100644 blob a2\tdb/migrations/002.sql\n',
  other: '100644 blob a1\tdb/migrations/001.sql\n100644 blob z\tsrc/app.ts\n',
  older: '100644 blob z\tsrc/app.ts\n',
};
let volumes: Array<{ Name: string; Labels: Record<string, string> }>;
let layers: string;
let failCopy: boolean;

const docker = () => exec.mock.calls.filter(([file]) => file === 'docker').map(([, args]) => (args as string[]).join(' '));
const names = () => volumes.map((v) => v.Name);

function fake(file: string, args: string[]): { stdout: string } {
  if (file === 'git') {
    const tree = TREES[args.at(-1)!];
    if (tree === undefined) throw new Error('fatal: not a tree object');
    return { stdout: tree };
  }
  if (failCopy && args[0] === 'run') throw new Error('cp: not found');
  if (args.includes('ps')) return { stdout: 'cid\n' };
  if (args[0] === 'inspect')
    return {
      stdout: JSON.stringify([{ Image: 'sha256:gone', Config: { Image: 'p-db' }, Mounts: [{ Type: 'volume', Name: 'p_datos', Destination: '/data' }] }]),
    };
  if (args[0] === 'image') return { stdout: `${layers}\n` };
  if (args[0] !== 'volume') return { stdout: '' };
  if (args[1] === 'ls') return { stdout: [...names(), ...(args.includes('--filter') ? [] : ['p_datos'])].join('\n') };
  if (args[1] === 'inspect') return { stdout: JSON.stringify(volumes) };
  if (args[1] === 'create') {
    const Labels = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '--label' ? [a.split(/=(.*)/s).slice(0, 2)] : [])));
    volumes.push({ Name: args.at(-1)!, Labels });
  }
  if (args[1] === 'rm') volumes = volumes.filter((v) => !args.includes(v.Name));

  return { stdout: '' };
}

const save = (sha = 'main') => saveBaseCopy(run, ['db'], baseKey({ db: layers }), sha);

beforeEach(() => {
  volumes = [];
  layers = '["sha256:pg17"]';
  failCopy = false;
  exec.mockReset();
  exec.mockImplementation(async (file: string, args: string[]) => fake(file, args));
});

it('seedsChanged is about what the commit has and the copy does not', async () => {
  expect(await seedsChanged('main', 'pr')).toBe(true);
  expect(await seedsChanged('main', 'other')).toBe(false);
  expect(await seedsChanged('main', 'older')).toBe(false);
  expect(await seedsChanged('gone', 'other')).toBe(true);
  expect(await seedsChanged(undefined, 'other')).toBe(true);
});

describe('baseCopy', () => {
  it('without a copy, the seed runs and nothing is kept: only the main branch makes one', async () => {
    const hooks = baseCopy(run, ['db']);

    const skipped = [await hooks.before(DATA), await hooks.before(SEED)];

    expect(skipped).toEqual([false, false]);
    expect(hooks.missing()).toBe(true);
    expect(volumes).toEqual([]);
  });

  it('with one, its data goes in before the database starts and the seed is skipped', async () => {
    await save();
    const hooks = baseCopy({ ...run, sha: 'other' }, ['db']);

    const skipped = [await hooks.before(DATA), await hooks.before(SEED), await hooks.before({ name: 'build', run: 'npm run build' })];

    expect(skipped).toEqual([false, true, false]);
    expect(hooks.missing()).toBe(false);
    expect(docker().at(-1)).toContain(`-v ${names()[0]}:/from -v p_datos:/to`);
  });

  it('a pull request with a migration of its own seeds on top, and the copy stays as it was', async () => {
    await save();
    const before = structuredClone(volumes);
    const hooks = baseCopy(run, ['db']);

    const skipped = [await hooks.before(DATA), await hooks.before(SEED)];

    expect(skipped).toEqual([false, false]);
    expect(volumes).toEqual(before);
    expect(docker().filter((call) => call.startsWith('run ') && call.includes(':/to'))).toHaveLength(2);
  });

  it('when that fails, it starts over once on an empty base', async () => {
    await save();
    const hooks = baseCopy(run, ['db']);
    await hooks.before(DATA);

    const again = [await hooks.startOver({ name: 'web', start: 'x' }), await hooks.startOver(SEED), await hooks.startOver(SEED)];

    expect(again).toEqual([false, true, false]);
    expect(docker()).toContain('volume rm p_datos');
  });

  it('an image with other layers has no copy', async () => {
    await save();
    layers = '["sha256:pg18"]';
    const hooks = baseCopy(run, ['db']);

    await hooks.before(DATA);

    expect(hooks.missing()).toBe(true);
  });
});

it('a copy that never finished is not used', async () => {
  await save();
  volumes = volumes.filter((v) => !v.Name.endsWith('-ok'));
  const hooks = baseCopy(run, ['db']);

  await hooks.before(DATA);

  expect(hooks.missing()).toBe(true);
});

it('when the copy cannot go in, the stack goes and the data load from scratch', async () => {
  await save();
  failCopy = true;
  const hooks = baseCopy({ ...run, sha: 'other' }, ['db']);

  const skipped = [await hooks.before(DATA), await hooks.before(SEED)];

  expect(skipped).toEqual([false, false]);
  expect(docker()).toContain('compose -p p -f /s/compose.json down --volumes --remove-orphans');
});

it('copies with the image by its name: the one built before may be gone by its ID', async () => {
  await save();
  await baseCopy(run, ['db']).before(DATA);

  const copies = docker().filter((call) => call.startsWith('run '));

  expect(copies).toHaveLength(2);
  expect(copies.every((call) => call.includes(' p-db -a '))).toBe(true);
  expect(docker().join('\n')).not.toContain('sha256:gone');
});

it('one that cannot be saved leaves nothing behind', async () => {
  failCopy = true;

  await expect(save()).rejects.toThrow('cp: not found');

  expect(volumes).toEqual([]);
});

it('a copy made again is used from then on, and the one before stays until the next', async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-28T10:00:00Z') });
  await save();
  const [first] = names();
  vi.setSystemTime(Date.parse('2026-12-29T10:00:00Z'));
  await save('pr');
  const second = names().find((name) => name !== first && name.endsWith('-db-0'))!;

  await baseCopy(run, ['db']).before(DATA);
  const from = docker().at(-1);
  vi.setSystemTime(Date.parse('2026-12-30T10:00:00Z'));
  await save('pr');
  vi.useRealTimers();

  expect(from).toContain(`-v ${second}:/from`);
  expect(names()).not.toContain(first);
  expect(names()).toContain(second);
});

it('emptyData takes the containers and the named volumes of the data services only', async () => {
  await emptyData(run, ['db']);

  expect(docker()).toContain('compose -p p -f /s/compose.json rm -f -s -v db');
  expect(docker().at(-1)).toBe('volume rm p_datos');
});
