import { createHash } from 'node:crypto';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { databasesIn, isData } from '@domains/runtime/seed-steps.js';
import { boxDataServices } from '@domains/runtime/box/stack.js';
import type { AppState, AppStep } from '@domains/runtime/types.js';
import { appEnv } from './env.js';
import { copyOut, createServices, pruneSnapshots, restore, seedFiles, serviceContainers, snapshotOf, snapshotVolumes, type StackRun } from './snapshot.js';
import { composeArgs } from './state.js';

// The base data every preview of a repo starts from (#1586, the manifest's
// commands with `data`), in volumes of ronin's (snapshot.ts). It's made only
// from the main branch (base-build.ts), so a pull request's migrations never
// reach another preview; and only the image of the services that hold it
// takes it out of use, so a new seed or
// migration doesn't make every preview load it all again: the ones the copy
// doesn't have run on top of it, in the preview that brings them.

const docker = (args: string[], cwd?: string) => host().exec('docker', args, { env: appEnv(), ...(cwd ? { cwd } : {}) });

// `images`: the layers of each service's image (snapshot.ts).
export function baseKey(images: Record<string, string>): string {
  const hash = createHash('sha256').update('seed\n');
  for (const service of Object.keys(images).sort()) hash.update(`${service} ${images[service]}\n`);

  return hash.digest('hex');
}

// Whether a commit has seeds or migrations the copy wasn't made with. One the
// copy has and the commit doesn't (an older branch) isn't a reason: its
// person can load the base data again. When they can't be compared, it runs.
export async function seedsChanged(from: string | undefined, to: string): Promise<boolean> {
  if (!from) return true;

  try {
    const [had, has] = await Promise.all([seedFiles(from), seedFiles(to)]);
    const known = new Set(had.map((e) => `${e.blob} ${e.path}`));

    return has.some((e) => !known.has(`${e.blob} ${e.path}`));
  } catch (error) {
    log.error(`no se pudieron comparar los datos base de ${from.slice(0, 7)} con los de ${to.slice(0, 7)}, el comando corre`, error);

    return true;
  }
}

// The data services of the stack in `run`, gone with what they hold. The
// rest of the stack has to be stopped, or not started yet.
export async function emptyData(run: StackRun, services: string[]): Promise<void> {
  const containers = await serviceContainers(run, services);
  await docker([...composeArgs(run.state), 'rm', '-f', '-s', '-v', ...services], run.dir);

  // `rm -v` only takes the anonymous ones.
  const named = new Set(containers.flatMap((c) => c.mounts.map((m) => m.name)));
  const left = (await docker(['volume', 'ls', '-q'])).stdout.split('\n').filter((name) => named.has(name));
  if (left.length) await docker(['volume', 'rm', ...left]);
}

// The services of the stack that hold the base data.
export const servicesOf = (state: AppState): Promise<string[]> => boxDataServices(state, databasesIn);

export interface BaseCopyHooks {
  // Whether to skip the step.
  before(step: AppStep): Promise<boolean>;
  // The seed failed: true when it was on the copy, whose data is gone now, so
  // the caller starts again on an empty base.
  startOver(step: AppStep): Promise<boolean>;
  missing(): boolean;
}

// What appUp calls around each step of a preview.
export function baseCopy(run: StackRun & { sha: string }, services: string[]): BaseCopyHooks {
  let copy: { sha?: string } | null = null;
  let missing = false;
  // Asked once, for all the commands that load data.
  let changed: Promise<boolean> | undefined;

  return {
    async before(step) {
      if ('compose' in step) {
        ({ copy } = await restore(run, services, baseKey));
        missing = copy === null;

        return false;
      }
      if (!isData(step) || !copy) return false;
      if (await (changed ??= seedsChanged(copy.sha, run.sha))) {
        log.info(`aplicación ${run.appName}: el código trae seeds o migraciones que la copia no tiene, corren sobre ella`);
        return false;
      }

      return true;
    },
    async startOver(step) {
      if (!isData(step) || !copy) return false;

      copy = null;
      await emptyData(run, services);

      return true;
    },
    missing: () => missing,
  };
}

// Whether there's a copy for the services as they are now; its key.
export async function baseCopyFor(run: StackRun, services: string[]): Promise<{ key: string; exists: boolean }> {
  const { images } = await createServices(run, services);
  const key = baseKey(images);

  return { key, exists: (await snapshotVolumes(snapshotOf(run.appName))).some((v) => v.key === key && v.complete) };
}

// The data of the stack in `run`, seeded at `sha`, as the app's copy. Its
// services stay stopped.
export async function saveBaseCopy(run: StackRun, services: string[], key: string, sha: string): Promise<void> {
  const containers = await serviceContainers(run, services);
  if (containers.every((c) => c.mounts.length === 0)) throw new Error(`${services.join(', ')} no guarda sus datos en un volumen: no hay nada que copiar`);

  await docker([...composeArgs(run.state), 'stop', ...services], run.dir);
  await copyOut(run.appName, containers, key, sha);
  await pruneSnapshots(snapshotOf(run.appName)).catch((error) => log.error(`aplicación ${run.appName}: no se pudieron borrar las copias viejas`, error));
}
