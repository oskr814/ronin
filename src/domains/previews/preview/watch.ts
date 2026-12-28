import { setTimeout as sleep } from 'node:timers/promises';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appRerun, crashedServices, startService, type CrashedService } from '@domains/runtime/app.js';
import { APP_MANIFEST_FILE, parseAppManifest } from '@domains/runtime/manifest.js';
import { readPreviewVars } from '@domains/runtime/preview-vars.js';
import type { PreviewCrash, PreviewState } from '../types.js';
import { crashLine } from './check.js';
import { acquirePreviewLock, previewWorkerBusy, releasePreviewLock } from './dirs.js';
import { patchPreview, previewManifestPath, readPreviewOf } from './state.js';

type Watched = Pick<PreviewState, 'prNumber' | 'dir' | 'appName' | 'crashed'>;

// How long one started again has to stay up before it's said to be.
const SETTLE_MS = 5_000;

// A service of the compose, with its container; a process, by its step
// again, on the same port and with the preview's variables.
async function startAgain(state: Watched, crash: CrashedService): Promise<void> {
  if (!crash.process) return startService(state.dir, crash.service);

  const app = parseAppManifest(await host().fs.readFile(await previewManifestPath(state.dir), 'utf8')).apps[state.appName];
  const step = app?.steps.find((s) => 'start' in s && s.name === crash.service);
  if (!app || !step) throw new Error(`el ${APP_MANIFEST_FILE} ya no define el paso "${crash.service}"`);

  await appRerun(state.dir, app, [step], (await readPreviewVars(state.prNumber)).vars);
}

// What changed since the last look: the services down that nothing was done
// about yet, and the ones left down that are up again (someone restarted
// the app). One that went down again after ronin started it stays as it is.
export async function servicesChanged(state: Watched): Promise<{ down: CrashedService[]; back: string[] } | null> {
  const settled = (state.crashed ?? []).filter((k) => k.again).map((k) => k.service);
  const all = await crashedServices(state.dir);
  const down = all.filter((c) => !settled.includes(c.service));
  const back = settled.filter((service) => !all.some((c) => c.service === service));

  return down.length || back.length ? { down, back } : null;
}

// A service of a preview up that goes down after its URL was handed over:
// its page still opens, and nothing works. It's started again, once;
// if it goes down again, the preview says so, and why. The caller holds the
// preview's lock.
export async function watchServices(state: Watched, now = new Date()): Promise<void> {
  const changed = await servicesChanged(state);
  if (!changed) return;

  const known = (state.crashed ?? []).filter((k) => !changed.back.includes(k.service));

  const crashes: PreviewCrash[] = [];
  for (const c of changed.down) {
    const again = known.some((k) => k.service === c.service);
    log.info(`preview pull request #${state.prNumber}: ${crashLine(c)} ${again ? 'Ya se había vuelto a arrancar.' : 'Se vuelve a arrancar.'}`);
    crashes.push({ ...c, at: now.toISOString(), again });
    if (!again)
      await startAgain(state, c).catch((error) => log.error(`preview pull request #${state.prNumber}: no se pudo volver a arrancar ${c.service}`, error));
  }

  const rest = known.filter((k) => !crashes.some((c) => c.service === k.service));
  const crashed = [...rest, ...crashes];
  await patchPreview(state.prNumber, crashed.length ? { crashed } : {}, crashed.length ? [] : ['crashed']);
}

// Its services, if no worker has it now: one that's updating it may have
// them down on purpose. The lock is only taken when one went down or came back: whoever
// asks for something of the preview while it's held is turned away. Asked by
// the preview's chat every few seconds (live-edit/daemon.ts), and by the
// sweep, for one whose chat isn't up.
export async function lookAtServices(state: PreviewState): Promise<void> {
  const { prNumber } = state;
  try {
    if ((await previewWorkerBusy(prNumber)) || !(await servicesChanged(state)) || !(await acquirePreviewLock(prNumber))) return;

    try {
      const current = await readPreviewOf(prNumber);
      if (current?.status === 'up') await watchServices(current);
    } finally {
      await releasePreviewLock(prNumber);
    }
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo ver si sus servicios siguen arriba`, error);
  }
}

// Once its data is made, before the preview is said to be ready: nobody
// looked while its worker was busy. The caller holds the lock.
export async function lookAfterData(prNumber: number): Promise<void> {
  try {
    const state = await readPreviewOf(prNumber);
    if (state?.status === 'up') await watchServices(state);
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo ver si sus servicios siguen arriba tras preparar los datos`, error);
  }
}

// The services of a preview up that are down, started again because a person
// asked (#1564). Returns their names, none when all were up, and null when
// the preview isn't; fails when one goes down again. The caller holds the lock.
export async function restartServices(prNumber: number, settleMs = SETTLE_MS): Promise<string[] | null> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up') return null;

  const down = await crashedServices(state.dir);
  for (const c of down) await startAgain(state, c);
  if (down.length) await sleep(settleMs);

  const still = down.length ? await crashedServices(state.dir) : [];
  const crashed = still.map((c): PreviewCrash => ({ ...c, at: new Date().toISOString(), again: true }));
  await patchPreview(prNumber, crashed.length ? { crashed } : {}, crashed.length ? [] : ['crashed']);
  if (still.length) throw new Error(still.map(crashLine).join(' '));

  return down.map((c) => c.service);
}
