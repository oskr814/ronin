import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import type { AppSession, SnapshotCopy } from '@domains/runtime/types.js';
import { fillVolumes, serviceContainers, snapshotDocker, snapshotOf, snapshotVolumes } from './snapshot.js';
import { APP_STATE_DIR, composeArgs, readState } from './state.js';

// The base data of an app, up on its own (#1566): the services of its
// `snapshot`, on another copy of the volumes ronin keeps, next to the
// preview and without touching it. What the seed catalog is written from
// while the preview is already in use (domains/previews/preview/catalog.ts).

const LABEL = 'ronin.snapshot.stack';

// Longer than whoever uses one takes: it's of a process that died.
const ABANDONED_MS = 2 * 60 * 60_000;

export interface SnapshotStack {
  // What follows `docker` to reach it, and its services.
  args: string[];
  services: string[];
  dir: string;
  close(): Promise<void>;
}

// The compose of those services alone. From the resolved one, whose volumes
// carry the name they have in the preview: left there, this stack would
// open the preview's own, and remove them when it goes. Its networks and
// ports are the preview's too. The image is the one the data was made with,
// by its ID, so nothing is built or pulled. What it mounts of the checkout,
// only to read.
export function snapshotCompose(resolved: any, images: SnapshotCopy['images'], created: string): any {
  const volumes: Record<string, object> = {};
  const services = Object.entries(images).map(([name, image]) => {
    const own = resolved.services?.[name];
    if (!own) throw new Error(`el compose de la aplicación no tiene el servicio ${name}`);

    const { build, ports, depends_on, container_name, networks, network_mode, links, external_links, volumes_from, profiles, restart, ...rest } = own;
    const mounts = (own.volumes ?? []).map((v: any) => (v?.type === 'bind' ? { ...v, read_only: true } : v));
    for (const v of mounts) if (v?.type === 'volume' && v.source) volumes[v.source] = {};

    return [name, { ...rest, image, pull_policy: 'never', volumes: mounts, labels: { ...labelsOf(own.labels), [LABEL]: created } }];
  });
  const { secrets, configs } = resolved;

  return { services: Object.fromEntries(services), volumes, ...(secrets ? { secrets } : {}), ...(configs ? { configs } : {}) };
}

const labelsOf = (labels: unknown): Record<string, string> =>
  labels && typeof labels === 'object' && !Array.isArray(labels) ? (labels as Record<string, string>) : {};

// How to bring it up, or null when the app's data has no whole copy. Reads
// all it needs of the preview now: by the time it's opened, it may be gone.
export async function snapshotStack(session: AppSession): Promise<(() => Promise<SnapshotStack>) | null> {
  const { copy, appName, dir } = session;
  if (!copy) return null;

  const volumes = (await snapshotVolumes(snapshotOf(appName))).filter((v) => v.key === copy.key);
  const file = (await readState(dir))?.composeFile;
  if (!file || !volumes.some((v) => v.complete)) return null;

  const config = snapshotCompose(JSON.parse(await host().fs.readFile(file, 'utf8')), copy.images, new Date().toISOString());
  const project = `ronin-copy-${snapshotOf(appName)}-${copy.key.slice(0, 12)}`;
  // Where only ronin writes, as an app's state.
  const base = join(activeRepo().worktreeBasePath, APP_STATE_DIR);
  const composeFile = join(base, `${project}.json`);
  const args = composeArgs({ project, composeFile });
  const services = Object.keys(copy.images);
  const close = async () => {
    await snapshotDocker([...args, 'down', '--volumes', '--remove-orphans'], base).catch((error) =>
      log.error(`${project}: 'docker compose down' falló`, error),
    );
    await rm(composeFile, { force: true });
  };

  return async () => {
    await mkdir(base, { recursive: true, mode: 0o700 });
    await writeFile(composeFile, JSON.stringify(config, null, 2), { mode: 0o600 });
    try {
      // What one that died left under the same name.
      await snapshotDocker([...args, 'down', '--volumes', '--remove-orphans'], base);
      await snapshotDocker([...args, 'create', ...services], base);
      await fillVolumes(await serviceContainers({ dir: base, state: { project, composeFile } }, services), volumes);
      await snapshotDocker([...args, 'up', '-d', '--wait', '--no-recreate', '--wait-timeout', '300', ...services], base);
    } catch (error) {
      await close();
      throw error;
    }

    return { args, services, dir: base, close };
  };
}

// The ones whose process died before taking them down. Returns how many went.
export async function pruneSnapshotStacks(now = Date.now()): Promise<number> {
  const { stdout } = await snapshotDocker([
    'ps',
    '-a',
    '--filter',
    `label=${LABEL}`,
    '--format',
    `{{.Label "com.docker.compose.project"}} {{.Label "${LABEL}"}}`,
  ]);
  const old = stdout
    .split('\n')
    .map((line) => line.trim().split(' '))
    .filter(([project, created]) => project && now - Date.parse(created ?? '') > ABANDONED_MS)
    .map(([project]) => project!);
  const projects = [...new Set(old)];
  for (const project of projects) await snapshotDocker(['compose', '-p', project, 'down', '--volumes', '--remove-orphans']);

  return projects.length;
}
