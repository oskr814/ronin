import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveCompose } from '../app/compose-config.js';
import { passVars } from '../app/vars.js';
import { boxCompose } from '../box/compose.js';
import { confineCompose } from '../confine.js';

// With the real `docker compose config`, which needs no daemon: which
// services come is what it answers.
const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0;

const COMPOSE = `
services:
  web:
    image: busybox
    depends_on:
      cache: { condition: service_started }
      mail: { condition: service_started, required: false }
  cache: { image: busybox }
  db: { image: busybox, profiles: [minimal], depends_on: [setup, cache], volumes: ["data:/data"] }
  setup: { image: busybox, profiles: [minimal] }
  report: { image: busybox, profiles: [reports], depends_on: [setup] }
  mail:
    image: busybox
    profiles: [tools]
    command: "send \${MODE:-x}"
    secrets: [host]
    volumes: ["shared:/shared"]
volumes: { data: {}, shared: { external: true } }
secrets: { host: { file: /etc/hosts } }
`;
// Without profiles: some versions of Compose refuse the file when an image is
// built from a service whose profile is off.
const IMAGES = `
services:
  api: { build: { context: ., additional_contexts: { base: "service:base" } } }
  base: { build: { context: ., additional_contexts: { root: "service:root" } } }
  root: { build: . }
  mail: { image: busybox }
`;
const BROKEN = `
services:
  app: { image: busybox, depends_on: [db] }
  db: { image: busybox, profiles: [minimal] }
`;

// The project's name is in the file, and one volume and one network have their own.
const NAMED = `
name: fijo
services:
  db: { image: busybox, volumes: ["datos:/d", "propio:/p", "ajeno:/a"], networks: [interna, propia] }
volumes: { datos: {}, propio: { name: propio }, ajeno: { name: de-la-maquina, external: true } }
networks: { interna: {}, propia: { name: propia } }
`;

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ronin-compose-config-'));
  await writeFile(join(dir, 'compose.yml'), COMPOSE);
  await writeFile(join(dir, 'images.yml'), IMAGES);
  await writeFile(join(dir, 'broken.yml'), BROKEN);
  await writeFile(join(dir, 'named.yml'), NAMED);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const resolve = (wanted?: string[], file = 'compose.yml', env: Record<string, string> = {}) =>
  resolveCompose({ dir, files: [file], env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } }, wanted);
const names = (config: any) => Object.keys(config.services).sort();

describe.skipIf(!hasCompose)('resolveCompose', () => {
  it('uses a service with a profile by its name, with what it needs, and takes the profile off (#1636)', async () => {
    const config = await resolve(['db']);

    expect(names(config)).toEqual(['cache', 'db', 'setup']);
    expect(Object.values<any>(config.services).filter((s) => 'profiles' in s)).toEqual([]);
    expect(Object.keys(config.volumes)).toEqual(['data']);
  });

  it('leaves out one that can be done without, and what it would be refused for', async () => {
    const config = await resolve(['web'], 'compose.yml', { MODE: '__RONIN_APP_VAR_MODE__' });

    expect(names(config)).toEqual(['cache', 'web']);
    expect(() => confineCompose(passVars(config, ['MODE']), dir)).not.toThrow();
  });

  it('still refuses what a named one asks for outside the checkout', async () => {
    const config = await resolve(['mail']);

    expect(() => confineCompose(config, dir)).toThrow(/secrets host: lee \/etc\/hosts, fuera del checkout/);
  });

  it('brings the services an image is built from, at any depth', async () => {
    const config = await resolve(['api'], 'images.yml');

    expect(names(config)).toEqual(['api', 'base', 'root']);
  });

  it('gives the ones without a profile when nobody names any, and none for an empty list', async () => {
    const [all, none] = await Promise.all([resolve(), resolve([])]);

    expect(names(all)).toEqual(['cache', 'web']);
    expect(names(none)).toEqual([]);
  });

  it('says which one is missing', async () => {
    await expect(resolve(['web', 'cola'])).rejects.toThrow(/no tiene el servicio "cola"; tiene: cache, db, mail/);
    await expect(resolve(['report'])).rejects.toThrow(/falta nombrar el servicio "setup".*\(report\).*otro perfil/);
    await expect(resolve(['db'], 'broken.yml')).rejects.toThrow(/falta el servicio "db", del que depende "app"/);
    expect(names(await resolve(['report', 'setup']))).toEqual(['report', 'setup']);
  });

  // As `up` would run it: the file ronin writes, in the preview's project.
  it('gives each preview its own volumes and networks, whatever names the file has (#1644)', async () => {
    const { config } = boxCompose(await resolve(undefined, 'named.yml'), 'ronin-app-x-net');
    await writeFile(join(dir, 'ronin.json'), JSON.stringify(config));

    const inProject = (project: string) => {
      const { stdout } = spawnSync('docker', ['compose', '-p', project, '-f', join(dir, 'ronin.json'), 'config', '--format', 'json'], { encoding: 'utf8' });
      const { volumes, networks } = JSON.parse(stdout);

      return [volumes, networks].map((all) => Object.values<any>(all).map((r) => r.name)).map((all) => all.sort());
    };

    expect(inProject('a')).toEqual([
      ['a_datos', 'a_propio', 'de-la-maquina'],
      ['a_interna', 'a_propia', 'ronin-app-x-net'],
    ]);
    expect(inProject('b')[0]).toEqual(['b_datos', 'b_propio', 'de-la-maquina']);
  });
});
