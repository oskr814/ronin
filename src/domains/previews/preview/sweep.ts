import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { sweepPreviewChats } from '../live-edit/launch.js';
import { acquirePreviewLock, launchPreviewWorker, legacyPreviewDirs, previewWorkerBusy, releasePreviewLock } from './dirs.js';
import { openChangeHeads } from './change.js';
import { pauseAndTell } from './room.js';
import { dropSavedData, savedDataPrs } from './saved.js';
import { pausePreview, stopPreview } from './start.js';
import { listPreviewStates, patchPreview, readPreviewOf } from './state.js';
import { lookAtServices } from './watch.js';
import { sweepPreviewVars } from '@domains/runtime/preview-vars.js';
import type { PreviewState } from '../types.js';

// With the preview's lock, or not at all: its worker (or a live session)
// has it now, and the next tick tries again.
async function withLock(prNumber: number, run: () => Promise<unknown>): Promise<void> {
  if (!(await acquirePreviewLock(prNumber))) return;
  try {
    await run();
  } finally {
    await releasePreviewLock(prNumber);
  }
}

// At boot in personal mode (#596): the active repo's previews up went down
// with the container that ran their processes. They're paused, their data
// kept, for /preview to bring back.
export async function stopLeftoverPreviews(): Promise<void> {
  for (const state of await listPreviewStates()) {
    if (state.status !== 'up') continue;

    log.info(`preview pull request #${state.prNumber}: su aplicación no sigue arriba tras reiniciar ronin, se pausa`);
    await withLock(state.prNumber, () => pausePreview(state.prNumber, 'restart'));
  }
}

// A preview lives as long as its PR: once it's merged or closed, its app,
// its data and its tailnet ports go. Runs every tick, and a merge starts an
// event handler that runs it (pull_request closed: see
// apps/api/webhooks/events.ts), so it goes right after. Costs nothing
// without previews: the PR list is only read when there's one. A preview
// whose worker is still running waits for the next tick.
//
// One up follows its PR: a new commit (ronin applying a requested change,
// or anyone's push) launches its update, which never brings it up from
// scratch (see updatePreview). The
// pull_request.synchronize event does it right away (launchPreviewUpdates);
// the sweep catches whatever that missed. Nor does it hold a stack forever
// on an open PR: previewTtlMinutes after it came up it's paused (#898, part
// 4), its data kept, and the PR is told `/preview` brings it back.
export async function sweepPreviews(now: Date = new Date()): Promise<void> {
  const previews = await listPreviewStates();
  const legacy = await legacyPreviewDirs();
  await sweepPreviewVars(now);
  if (previews.length === 0 && legacy.length === 0) return forgetOldData();

  // What's left of previews from before the workshop goes.
  for (const pr of legacy) await withLock(pr, () => stopPreview(pr));
  if (previews.length === 0) return forgetOldData();

  const heads = await openChangeHeads(previews.map((s) => s.prNumber));
  const updating = new Set<number>();
  for (const state of previews) {
    const pr = state.prNumber;
    if (await previewWorkerBusy(pr)) continue;

    const head = heads.get(pr);
    if (head === undefined) {
      log.info(`preview pull request #${pr}: el pull request ya no está abierto, bajando su preview`);
      await withLock(pr, () => stopPreview(pr));
      await dropSavedData([pr]);
    } else if (state.status === 'up' && !(await pauseIfDue(state, now)) && state.sha !== head && state.held?.sha !== head) {
      // One that couldn't follow this commit already said why: only a newer one is tried.
      log.info(`preview pull request #${pr}: quedó atrás de ${head.slice(0, 7)}, sigue al pull request`);
      launchUpdate(pr);
      updating.add(pr);
    }
  }

  const up = (await listPreviewStates()).filter((s) => s.status === 'up' && heads.has(s.prNumber));
  for (const state of up) if (!updating.has(state.prNumber)) await lookAtServices(state);

  await forgetOldData();

  // Every preview up has its chat (#898, part 6c).
  const db = getDb();
  if (!db) return;
  await sweepPreviewChats(
    db,
    activeRepo().productRepo,
    up.map((s) => ({ pr: s.prNumber, ...(s.by ? { by: s.by } : {}) })),
  );
}

// The data kept for PRs without a preview, once they're merged or closed.
// It costs a query to the code host, so at most once an hour.
const FORGET_EVERY_MS = 60 * 60_000;
const forgotten = new Map<string, number>();

async function forgetOldData(): Promise<void> {
  const { productRepo } = activeRepo();
  if (Date.now() - (forgotten.get(productRepo) ?? 0) < FORGET_EVERY_MS) return;

  forgotten.set(productRepo, Date.now());
  const withPreview = new Set((await listPreviewStates()).map((s) => s.prNumber));
  const saved = (await savedDataPrs()).filter((pr) => !withPreview.has(pr));
  if (saved.length === 0) return;

  const open = await openChangeHeads(saved);
  await dropSavedData(saved.filter((pr) => !open.has(pr)));
}

// True when it paused the preview.
async function pauseIfDue(state: PreviewState, now: Date): Promise<boolean> {
  if (!config.previewsEnabled) {
    log.info(`preview pull request #${state.prNumber}: las previews están apagadas, se pausa`);
    await withLock(state.prNumber, () => pausePreview(state.prNumber, 'off'));

    return true;
  }

  const ttlMinutes = config.previewTtlMinutes;
  if (!(ttlMinutes > 0)) return false;

  const startedAt = state.startedAt ? Date.parse(state.startedAt) : NaN;
  if (Number.isNaN(startedAt)) {
    await patchPreview(state.prNumber, { startedAt: now.toISOString() });
    return false;
  }
  if (now.getTime() - startedAt < ttlMinutes * 60_000) return false;

  log.info(`preview pull request #${state.prNumber}: pasaron ${ttlMinutes} min desde que se levantó, se pausa`);
  let paused = false;
  await withLock(state.prNumber, async () => {
    paused = await pauseAndTell(state.prNumber, 'ttl');
  });

  return paused;
}

function launchUpdate(prNumber: number): void {
  try {
    launchPreviewWorker({ repo: activeRepo().productRepo, prNumber, action: 'update' });
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo lanzar la actualización`, error);
  }
}

// New commits on `prs` (pull_request.synchronize: see
// apps/api/webhooks/handler.ts): each one with a preview up gets its
// update; a paused one moves when it comes back. The worker compares the
// SHA itself, so this reads nothing from the code host. One whose worker is busy
// is skipped: an update reads the PR's head again before it ends, and a
// /preview still coming up is left to the sweep.
export async function launchPreviewUpdates(prs: number[]): Promise<void> {
  if (!config.previewsEnabled) return;

  for (const pr of prs) {
    if ((await readPreviewOf(pr))?.status !== 'up' || (await previewWorkerBusy(pr))) continue;

    log.info(`preview pull request #${pr}: commit nuevo, actualizándola`);
    launchUpdate(pr);
  }
}
