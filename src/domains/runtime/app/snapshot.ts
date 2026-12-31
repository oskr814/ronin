import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { seedEntries, type TreeEntry } from '@domains/runtime/seed-files.js';
import type { AppState } from '@domains/runtime/types.js';
import { appEnv } from './env.js';
import { composeArgs } from './state.js';

// The copies of an app's data (base-copy.ts, docs/DESIGN.md §12): the
// volumes of the services that hold it, in volumes of ronin's, by a key.
//
// Everything happens inside the Docker daemon (a dind in the image, which
// sees none of ronin's files): a volume is copied to another with the
// service's own image, so nothing is mounted from the host and nothing is
// pulled. A copy that can't be used never fails the preview: it's logged,
// and the data load again.

const LABEL = 'ronin.snapshot';
const KEY_LABEL = 'ronin.snapshot.key';
const SERVICE_LABEL = 'ronin.snapshot.service';
const DESTINATION_LABEL = 'ronin.snapshot.destination';
const CREATED_LABEL = 'ronin.snapshot.created';
const COMPLETE_LABEL = 'ronin.snapshot.complete';
const SHA_LABEL = 'ronin.snapshot.sha';

// The copies kept per repo and app: the newest ones, the rest go.
export const SNAPSHOTS_KEPT = 2;

// A copy that never finished (ronin stopped halfway) goes after this long:
// one saving now is younger.
const UNFINISHED_MS = 60 * 60_000;

export interface SnapshotVolume {
  name: string;
  // <repo-slug>-<app>: whose copy it is.
  of: string;
  key: string;
  service?: string;
  destination?: string;
  created: string;
  // The commit its data came from.
  sha?: string;
  // The marker that the copy is whole, written last.
  complete: boolean;
}

export interface ServiceContainer {
  service: string;
  id: string;
  // Its image by name: compose builds it more than once, and the one the
  // container was created from may be gone by its ID (#1643).
  image: string;
  // Its volumes (named or anonymous), by where they're mounted.
  mounts: Array<{ name: string; destination: string }>;
}

export interface StackRun {
  appName: string;
  dir: string;
  state: AppState;
  logFile: string;
}

const docker = (args: string[], cwd?: string) => host().exec('docker', args, { env: appEnv(), maxBuffer: 16 * 1024 * 1024, ...(cwd ? { cwd } : {}) });

export function snapshotOf(appName: string): string {
  return `${activeRepo().productRepo}-${appName}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

// ronin's copies, of one repo and app or all.
export async function snapshotVolumes(of?: string): Promise<SnapshotVolume[]> {
  const { stdout } = await docker(['volume', 'ls', '-q', '--filter', `label=${of ? `${LABEL}=${of}` : LABEL}`]);
  const names = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (names.length === 0) return [];

  const inspected = JSON.parse((await docker(['volume', 'inspect', ...names])).stdout) as Array<{
    Name: string;
    Labels?: Record<string, string> | null;
  }>;

  return inspected.map(({ Name, Labels }) => {
    const labels = Labels ?? {};

    return {
      name: Name,
      of: labels[LABEL] ?? '',
      key: labels[KEY_LABEL] ?? '',
      ...(labels[SERVICE_LABEL] ? { service: labels[SERVICE_LABEL] } : {}),
      ...(labels[DESTINATION_LABEL] ? { destination: labels[DESTINATION_LABEL] } : {}),
      created: labels[CREATED_LABEL] ?? '',
      ...(labels[SHA_LABEL] ? { sha: labels[SHA_LABEL] } : {}),
      complete: labels[COMPLETE_LABEL] === '1',
    };
  });
}

// The container of each service, as compose created it: its image and its
// volumes. Bind mounts are the checkout's, not data.
export async function serviceContainers(
  run: { dir: string; state: Pick<AppState, 'project' | 'composeFile'> },
  services: string[],
): Promise<ServiceContainer[]> {
  const containers: ServiceContainer[] = [];
  for (const service of services) {
    const { stdout } = await docker([...composeArgs(run.state), 'ps', '-a', '-q', service], run.dir);
    const ids = stdout.split('\n').filter((line) => line.trim());
    if (ids.length !== 1) throw new Error(`el servicio ${service} tiene ${ids.length} contenedores, no uno`);

    const id = ids[0].trim();
    const [inspected] = JSON.parse((await docker(['inspect', id])).stdout) as Array<{
      Config: { Image: string };
      Mounts?: Array<{ Type: string; Name?: string; Destination: string }>;
    }>;
    const mounts = (inspected.Mounts ?? [])
      .filter((m) => m.Type === 'volume' && m.Name)
      .map((m) => ({ name: m.Name as string, destination: m.Destination }))
      .sort((a, b) => a.destination.localeCompare(b.destination));
    containers.push({ service, id, image: inspected.Config.Image, mounts });
  }

  return containers;
}

// One volume into another, with the image of the service it belongs to: as
// root, so the files keep their owners; without network.
async function copyVolume(from: string, to: string, image: string): Promise<void> {
  await docker(['run', '--rm', '--network', 'none', '-u', '0', '--entrypoint', 'cp', '-v', `${from}:/from`, '-v', `${to}:/to`, image, '-a', '/from/.', '/to/']);
}

// A copy into the volumes of containers not started yet, by where each is mounted.
async function fillVolumes(containers: ServiceContainer[], copy: SnapshotVolume[]): Promise<void> {
  for (const container of containers) {
    const volumes = copy.filter((v) => !v.complete && v.service === container.service);
    const wanted = container.mounts.map((m) => m.destination).join('\n');
    const saved = volumes
      .map((v) => v.destination)
      .sort()
      .join('\n');
    if (wanted !== saved) throw new Error(`los volúmenes de ${container.service} no son los de la copia`);

    for (const mount of container.mounts) {
      const from = volumes.find((v) => v.destination === mount.destination) as SnapshotVolume;
      await copyVolume(from.name, mount.name, container.image);
    }
  }
}

// The whole copies of a key, the newest first.
function wholeCopies(volumes: SnapshotVolume[], key: string): SnapshotVolume[][] {
  const mine = volumes.filter((v) => v.key === key);
  const whole = mine.filter((v) => v.complete).sort((a, b) => b.created.localeCompare(a.created));

  return whole.map(({ created }) => mine.filter((v) => v.created === created));
}

export async function seedFiles(sha: string): Promise<TreeEntry[]> {
  const { stdout } = await host().exec('git', ['ls-tree', '-r', '--full-tree', sha], { cwd: activeRepo().productRepoPath, maxBuffer: 64 * 1024 * 1024 });

  return seedEntries(stdout);
}

// What an image has, for a key: its layers. Its ID is another in each compose
// project, which labels what it builds (#1643).
async function layersOf(image: string): Promise<string> {
  const { stdout } = await docker(['image', 'inspect', '-f', '{{json .RootFS.Layers}}', image]);

  return stdout.trim();
}

// The containers of the services that hold the data, created and not
// started, with the layers of the image of each.
export async function createServices(run: StackRun, services: string[]): Promise<{ containers: ServiceContainer[]; images: Record<string, string> }> {
  const args = [...composeArgs(run.state), 'create', '--build', ...services];
  await host().runLogged(`docker ${args.join(' ')}`, { cwd: run.dir, env: appEnv(), logFile: run.logFile, timeoutMs: 20 * 60_000 });
  const containers = await serviceContainers(run, services);
  const images: Record<string, string> = {};
  for (const { service, image } of containers) images[service] = await layersOf(image);

  return { containers, images };
}

export interface Restored {
  key: string | null;
  // The copy its data came from, null without one. `sha`: its commit's.
  copy: { sha?: string } | null;
}

// Before the data services start: their containers, created and not started,
// give the key; with a whole copy for it, the newest goes into their volumes.
// Null key when it couldn't be known (nothing is saved).
export async function restore(run: StackRun, services: string[], keyOf: (images: Record<string, string>) => string | Promise<string>): Promise<Restored> {
  const of = snapshotOf(run.appName);
  let key: string;
  let containers: ServiceContainer[];
  let copy: SnapshotVolume[] | undefined;
  try {
    const created = await createServices(run, services);
    containers = created.containers;
    key = await keyOf(created.images);
    [copy] = wholeCopies(await snapshotVolumes(of), key);
  } catch (error) {
    log.error(`aplicación ${run.appName}: no se pudo saber si hay una copia de sus datos, se cargan desde cero`, error);
    return { key: null, copy: null };
  }

  if (!copy) {
    log.info(`aplicación ${run.appName}: sin copia de sus datos (${key.slice(0, 12)}), se cargan desde cero`);
    return { key, copy: null };
  }

  try {
    await fillVolumes(containers, copy);
    log.info(`aplicación ${run.appName}: datos desde la copia ${key.slice(0, 12)}`);

    return { key, copy: copy[0]!.sha ? { sha: copy[0]!.sha } : {} };
  } catch (error) {
    // Nothing has started yet: the stack goes whole, and comes up empty.
    log.error(`aplicación ${run.appName}: no se pudo restaurar la copia de sus datos, se cargan desde cero`, error);
    await docker([...composeArgs(run.state), 'down', '--volumes', '--remove-orphans'], run.dir).catch((e) =>
      log.error(`aplicación ${run.appName}: 'docker compose down' falló`, e),
    );

    return { key: null, copy: null };
  }
}

// The volumes of services already stopped, into a copy of ronin's: whole, or
// nothing of it stays. `sha`: the commit its data came from. One key may have
// more than one.
export async function copyOut(appName: string, containers: ServiceContainer[], key: string, sha: string): Promise<void> {
  const of = snapshotOf(appName);
  const at = new Date();
  const prefix = `ronin-snap-${of}-${key.slice(0, 12)}-${at.getTime().toString(36)}`;
  const labels = (extra: Record<string, string>) =>
    Object.entries({ [LABEL]: of, [KEY_LABEL]: key, [CREATED_LABEL]: at.toISOString(), [SHA_LABEL]: sha, ...extra }).flatMap(([k, v]) => [
      '--label',
      `${k}=${v}`,
    ]);
  const created: string[] = [];
  try {
    for (const container of containers) {
      for (const [i, mount] of container.mounts.entries()) {
        const name = `${prefix}-${container.service}-${i}`;
        await docker(['volume', 'create', ...labels({ [SERVICE_LABEL]: container.service, [DESTINATION_LABEL]: mount.destination }), name]);
        created.push(name);
        await copyVolume(mount.name, name, container.image);
      }
    }
    await docker(['volume', 'create', ...labels({ [COMPLETE_LABEL]: '1' }), `${prefix}-ok`]);
  } catch (error) {
    for (const name of created) await docker(['volume', 'rm', name]).catch(() => undefined);
    throw error;
  }
  log.info(`aplicación ${appName}: copia de sus datos guardada (${key.slice(0, 12)})`);
}

// Keeps the SNAPSHOTS_KEPT newest whole copies of each repo and app (or of
// `of`), and removes the rest, and those left unfinished. Returns how many
// copies went.
export async function pruneSnapshots(of?: string, now = Date.now()): Promise<number> {
  const byKey = new Map<string, SnapshotVolume[]>();
  const idOf = (volume: SnapshotVolume) => `${volume.of} ${volume.key} ${volume.created}`;
  for (const volume of await snapshotVolumes(of)) byKey.set(idOf(volume), [...(byKey.get(idOf(volume)) ?? []), volume]);

  const whole = [...byKey.values()].filter((volumes) => volumes.some((v) => v.complete));
  const kept = new Set<string>();
  for (const owner of new Set(whole.map((volumes) => volumes[0].of))) {
    whole
      .filter((volumes) => volumes[0].of === owner)
      .sort((a, b) => b[0].created.localeCompare(a[0].created))
      .slice(0, SNAPSHOTS_KEPT)
      .forEach((volumes) => kept.add(idOf(volumes[0])));
  }

  let removed = 0;
  for (const [id, volumes] of byKey) {
    const unfinished = !volumes.some((v) => v.complete);
    const old = !volumes[0].created || now - Date.parse(volumes[0].created) > UNFINISHED_MS;
    if (kept.has(id) || (unfinished && !old)) continue;

    // The marker first: a copy without it is never restored.
    const ordered = [...volumes].sort((a, b) => Number(b.complete) - Number(a.complete));
    for (const volume of ordered) await docker(['volume', 'rm', volume.name]).catch((error) => log.error(`no se pudo borrar el volumen ${volume.name}`, error));
    removed++;
  }

  return removed;
}
