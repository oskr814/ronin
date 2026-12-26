import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { log } from '@platform/logger.js';
import { placeOf, type Place } from './pins.js';
import { BEAT_MS, clearState, DEAD_MS, lockInstall } from './state.js';

// Uninstalls an agent's program (#1488): its folder in the volume, with the
// version before. Never under an agent that's running: the API and the
// runner don't see each other's processes, so each agent that starts leaves
// a file here that's touched while it lives.

const USES = '.using';

// What it needs of a process: when it ends, or that it never started.
interface Started {
  once(event: 'close' | 'error', done: () => void): unknown;
}

// An agent's process that just started: in use until it ends. One whose
// ronin died stops being touched, and stops counting.
export function noteUse(kind: string, child: Started): void {
  const place = placeOf(kind);
  if (!place || !existsSync(place.dir)) return;

  const file = join(place.dir, USES, randomBytes(8).toString('hex'));
  try {
    mkdirSync(join(place.dir, USES), { recursive: true, mode: 0o755 });
    writeFileSync(file, '');
  } catch (error) {
    // It runs all the same.
    log.error(`no se pudo anotar que ${place.pin.name} está en uso`, error);
    return;
  }

  const beating = setInterval(() => void utimes(file, new Date(), new Date()).catch(() => {}), BEAT_MS);
  beating.unref();
  const done = () => {
    clearInterval(beating);
    rmSync(file, { force: true });
  };
  child.once('close', done);
  child.once('error', done);
}

async function isRunning(place: Place, now = Date.now()): Promise<boolean> {
  const dir = join(place.dir, USES);
  for (const name of await readdir(dir).catch(() => [])) {
    const beat = await stat(join(dir, name)).catch(() => null);
    if (beat && now - beat.mtimeMs < DEAD_MS) return true;
  }

  return false;
}

const has = (at: string, { pin }: Place) => existsSync(join(at, pin.version, pin.build.bin));

// The one an image of one's own brings isn't in the volume: it stays.
export const isRemovable = (place: Place): boolean => has(place.dir, place) && !has(place.bundled, place);

const versionsIn = async (dir: string) =>
  (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => join(dir, e.name));

// What uninstalling it frees.
export async function takenBytes(place: Place): Promise<number> {
  let bytes = 0;
  for (const version of await versionsIn(place.dir))
    for (const name of await readdir(version, { recursive: true }).catch(() => [])) {
      const file = await lstat(join(version, name)).catch(() => null);
      if (file?.isFile()) bytes += file.size;
    }

  return bytes;
}

export type UninstallEnd = 'uninstalled' | 'busy' | 'running';

export async function uninstall(place: Place): Promise<UninstallEnd> {
  // The install's lock: neither one while the other goes on.
  const release = await lockInstall(place);
  if (!release) return 'busy';

  try {
    if (await isRunning(place)) return 'running';

    // Aside first, so there's never half a program there; what a cut leaves, the next install drops.
    for (const version of await versionsIn(place.dir)) {
      const aside = join(place.dir, `.new-${randomBytes(4).toString('hex')}`);
      await rename(version, aside);
      await rm(aside, { recursive: true, force: true });
    }
    await clearState(place);
    log.info(`${place.pin.name} se desinstaló`);

    return 'uninstalled';
  } finally {
    await release();
  }
}
