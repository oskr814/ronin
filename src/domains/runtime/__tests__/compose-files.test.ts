import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { composeFilesOf, servicesIn } from '../compose-files.js';

const COMPOSE = `
x-comun: &comun
  restart: unless-stopped
services:
  db:
    <<: *comun
    image: postgres:16
  cache:
    image: valkey/valkey:8
    healthcheck: { test: [CMD, valkey-cli, ping] }
  api:
    build: .
    depends_on: { db: { condition: service_healthy }, cache: {} }
  cola:
    image: northwind/cola:2
    depends_on: [db]
`;

let dir: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
const write = async (path: string, text: string) => {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), text);
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ronin-compose-files-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  await write('docker-compose.dev.yml', COMPOSE);
  await write('infra/compose.yaml', 'services: { db: { image: "mysql:8" } }');
  await write('compose.roto.yml', 'services: [');
  await write('composer.yml', 'services: { no: { image: x } }');
  git('add', '-A');
  git('commit', '-qm', 'uno');
  await write('compose.yml', COMPOSE);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('composeFilesOf', () => {
  it('finds the ones committed in the base branch, in any folder, and leaves out the ones it cannot read', async () => {
    const entry = { productRepoPath: dir, worktreeBaseRef: 'main' } as RepoEntry;

    const found = await composeFilesOf(entry);

    expect(Object.keys(found)).toEqual(['docker-compose.dev.yml', 'infra/compose.yaml']);
    expect(found['infra/compose.yaml']).toEqual([{ name: 'db', image: 'mysql:8', check: 'mysqladmin' }]);
  });
});

describe('servicesIn', () => {
  it('reads each service, how it is known to be ready and what it depends on', () => {
    const services = servicesIn(COMPOSE);

    expect(services).toEqual([
      { name: 'db', image: 'postgres:16', check: 'pg_isready' },
      { name: 'cache', image: 'valkey/valkey:8', check: 'healthcheck' },
      { name: 'api', image: '', check: null, dependsOn: ['db', 'cache'] },
      { name: 'cola', image: 'northwind/cola:2', check: null, dependsOn: ['db'] },
    ]);
  });

  it('tells the ones with a profile, and leaves out what Docker would not bring up with one', () => {
    const services = servicesIn(`
services:
  web:
    image: web
    depends_on: { db: {}, mail: { required: false }, cache: { required: false } }
  db: { image: "postgres:16", profiles: [minimal], depends_on: { admin: { required: false } } }
  admin: { image: admin, profiles: [minimal, tools] }
  mail: { image: mail, profiles: [tools] }
  cache: { image: cache, profiles: [] }
`);

    expect(services?.map(({ name, dependsOn, profiles }) => [name, dependsOn, profiles])).toEqual([
      ['web', ['db', 'cache'], undefined],
      ['db', ['admin'], ['minimal']],
      ['admin', undefined, ['minimal', 'tools']],
      ['mail', undefined, ['tools']],
      ['cache', undefined, undefined],
    ]);
  });

  it('is null for what is not a compose', () => {
    const read = ['services: [', 'hola', 'version: 3'].map(servicesIn);

    expect(read).toEqual([null, null, null]);
  });
});
