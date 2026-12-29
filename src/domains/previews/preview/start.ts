import { join } from 'node:path';
import { previewRunGroup } from '@platform/agents/run-group.js';
import { markWorkshopApp } from '@platform/agents/workshop.js';
import { config } from '@platform/config/config.js';
import type { PreviewChange } from './change.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appDown, appPause, appStateDir, appUp, checkoutAgent, removeAppCheckout, type AppVars } from '@domains/runtime/app.js';
import { publicUrl } from '@domains/runtime/manifest.js';
import { SHARED_DATA } from '@domains/runtime/box/definition.js';
import { parsePortRange } from '../reservations.js';
import { chooseApps, pagesOf } from './apps.js';
import { AppUpFailure, failureLogs } from './attempt.js';
import { checkPreview } from './check.js';
import { previewCheckout } from './checkout.js';
import { seedOnlyData } from './data.js';
import { EarlyData } from './early.js';
import { legacyPreviewDirFor } from './dirs.js';
import { makeRoom } from './room.js';
import { prFiles, previewManifest, previewPorts } from './manifest.js';
import { missingVars } from './missing-vars.js';
import { previewHost, servePort, unservePort } from './publish.js';
import {
  deletePreview,
  markPrepared,
  patchPreview,
  previewManifestPath,
  readPreviewOf,
  recordTimings,
  rememberLeft,
  reservations,
  writePreview,
} from './state.js';
import { measure } from './timings.js';
import { lookAfterData } from './watch.js';
import { wantBaseData } from '@domains/runtime/base-data.js';
import { dropPreviewVars, readPreviewVars } from '@domains/runtime/preview-vars.js';
import type { AppSession } from '@domains/runtime/types.js';
import type { PreviewCheck, PreviewResult, PreviewState } from '../types.js';

// What the app printed, which may have the values of its variables (#1162):
// it goes once nobody is to read it.
async function dropLogs(dir: string): Promise<void> {
  const stateDir = await appStateDir(dir);
  const names = await host()
    .fs.readdir(stateDir)
    .catch(() => [] as string[]);

  for (const name of names) if (name.endsWith('.log')) await host().fs.rm(join(stateDir, name), { force: true });
}

// Unpublishes and takes down the app of the preview in `dir`, its data
// too, keeping the checkout. Never throws, like appDown.
async function takeDown(dir: string, state: Pick<PreviewState, 'published' | 'ports' | 'status'> | null): Promise<void> {
  if (state?.status !== 'paused') for (const port of state?.published?.map((p) => p.public) ?? state?.ports ?? []) await unservePort(port);
  await appDown(dir);
  await dropLogs(dir);
  await reservations().releasePorts(dir);
  await reservations().releaseSlots(dir);
  await host().fs.rm(await previewManifestPath(dir), { force: true });
}

// A preview from before the workshop (#898, part 4): its checkout of its
// own goes with its app. Its state was a preview.json next to the app's.
export async function takeDownLegacy(prNumber: number): Promise<boolean> {
  const dir = legacyPreviewDirFor(prNumber);
  if (!(await host().fs.exists(dir))) return false;

  const file = join(await appStateDir(dir), 'preview.json');
  const old = await host()
    .fs.readFile(file, 'utf8')
    .then(
      (text) => JSON.parse(text) as PreviewState,
      () => null,
    );
  await takeDown(dir, old ? { ...old, status: 'up' } : null);
  await host().fs.rm(file, { force: true });
  await removeAppCheckout(dir, 'stopPreview');

  return true;
}

// Where bringing the app up is told (platform/commands/store.ts's stages).
export interface PreviewStages {
  start(text: string): Promise<void>;
  end(error?: string): Promise<void>;
}

// `startedAt`: when the preview came up, for a rebuild that an update fell
// back to: the TTL keeps counting from there. The result is handed over as
// soon as the app is up (#898, part 5): the data comes after, in
// `pendingData`, which the caller awaits once it has given the URL.
export async function startPreview(
  prNumber: number,
  pr: PreviewChange,
  args?: string,
  opts: { startedAt?: string; origin?: 'tablero'; stages?: PreviewStages } = {},
): Promise<PreviewResult> {
  const began = new Date();
  // All its agents are one run on the dashboard: the preview (run-group.ts).
  const group = previewRunGroup(prNumber, began);
  const { publicHost, publicScheme } = await previewHost();
  const existing = await readPreviewOf(prNumber);
  if (existing) await takeDown(existing.dir, existing);
  await takeDownLegacy(prNumber);

  // The workshop's commit: the PR's head, or, while a run works in it,
  // where the run has it.
  const { dir, sha, moved } = await previewCheckout(prNumber, pr);
  const at = moved ? { ...pr, headSha: sha } : pr;
  const manifest = await previewManifest(at);
  const files = await prFiles(at);
  const as = await checkoutAgent(dir);
  const { vars, version } = await readPreviewVars(prNumber);

  const owner = { dir, prNumber };
  const range = parsePortRange(config.previewPortRange);
  const publicPort = () => reservations().allocatePort(range, owner);
  // Its data begins before the app is up, when its base data is known to be in.
  const early = new EarlyData({ prNumber, pr: at, group });
  // The apps the pull request is about, or the ones asked for, with what they need.
  const bringUp = async () => {
    await reservations().releasePorts(dir);
    const chosen = await chooseApps(manifest, args, files, sha);
    try {
      const session = await appUp(dir, chosen.appName, {
        instance: `pr-${prNumber}`,
        publicHost,
        publicScheme,
        publicPort,
        manifest: chosen.manifest,
        snapshotCommit: sha,
        vars,
        ...(as ? { as } : {}),
        ...(config.previewPrepareData ? { onData: (home) => early.begin(home, chosen.instruction) } : {}),
      });

      return { session, ...chosen };
    } catch (error) {
      await early.drop();
      await reservations().releasePorts(dir);
      const logs = await failureLogs(dir, vars);
      await dropLogs(dir);
      throw new AppUpFailure((error as Error).message, missingVars(`${(error as Error).message}\n${logs}`));
    }
  };

  // The ports it goes out on, the page's first.
  const publish = async (session: AppSession) => {
    const locals = previewPorts(session);
    const publicPorts = (session.ctx.publicPorts ??= {});
    for (const local of locals) publicPorts[String(local)] ??= await publicPort();

    return { published: locals.map((local) => ({ public: publicPorts[String(local)], local })), url: publicUrl(locals[0], session.ctx) };
  };
  // The app runs from the workshop from here on: the tick's sweep leaves it
  // alone while it builds, which takes minutes, not only once it's up. A PR
  // whose branch isn't ronin's has no open head in the sweep to keep it.
  await markWorkshopApp(dir, true);
  let up: Awaited<ReturnType<typeof bringUp>>;
  try {
    // Past the limits, the oldest up is paused: this one never waits for it.
    await makeRoom(prNumber);
    await opts.stages?.start(`Levantando la aplicación con el código de \`${sha.slice(0, 7)}\`.`);
    // appUp tears down what it started if it fails.
    up = await bringUp();
    await opts.stages?.end();
  } catch (error) {
    await early.drop();
    await opts.stages?.end((error as Error).message.split('\n')[0].slice(0, 300));
    await appDown(dir);
    await reservations().releasePorts(dir);
    await deletePreview(prNumber);
    await markWorkshopApp(dir, false);
    throw error;
  }
  const { session, appName, instruction, chosen } = up;
  // For the next one: this one already loaded its own (#1586).
  if (session.noBaseCopy) await wantBaseData(SHARED_DATA);

  // When the base seed is enough, the data goes with the URL: no agent.
  const seeded = config.previewPrepareData ? await seedOnlyData(prNumber, appName, at.body, instruction) : null;
  let result: PreviewResult;
  try {
    const { published, url } = await publish(session);
    const pages = pagesOf(up.manifest, appName, session.ctx);
    // Written before publishing, so a failure halfway still knows which
    // ports to unpublish.
    const state: PreviewState = {
      prNumber,
      status: 'up',
      dir,
      appName,
      chosen,
      ...(pages.length ? { pages } : {}),
      sha,
      url,
      published,
      startedAt: opts.startedAt ?? new Date().toISOString(),
      ...(args?.trim() ? { args: args.trim() } : {}),
      ...(instruction ? { instruction } : {}),
      ...(version ? { varsVersion: version } : {}),
      ...(config.previewPrepareData && !seeded ? { preparing: true } : {}),
      ...(seeded ? { data: seeded } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      // Until the worker says who asked this time (worker.ts, handOver).
      ...(existing?.by ? { by: existing.by } : {}),
      timings: {
        kind: 'start',
        at: began.toISOString(),
        steps: session.steps ?? [],
        urlMs: Date.now() - began.getTime(),
      },
    };
    await writePreview(state);
    await host().fs.writeFile(await previewManifestPath(dir), up.manifest);
    for (const p of published) await servePort(p.public, p.local);
    log.info(`preview pull request #${prNumber}: ${chosen.join(', ')} arriba en ${url}`);
    result = {
      appName,
      sha,
      url,
      ...(pages.length ? { pages } : {}),
      ...(seeded ? { data: seeded } : {}),
      pendingCheck: () => checkLater(prNumber, { session, url, vars, sha }),
    };
  } catch (error) {
    await early.drop();
    await takeDown(dir, await readPreviewOf(prNumber));
    await deletePreview(prNumber);
    await markWorkshopApp(dir, false);
    throw error;
  }
  if (!config.previewPrepareData) {
    await recordTimings(prNumber, {}, true);

    return result;
  }
  if (seeded) {
    await recordTimings(prNumber, { dataMs: Date.now() - began.getTime() }, true);

    return result;
  }

  const { load, timings, data: preparing } = early.take(session, instruction);
  const pendingData = async () => {
    const data = await preparing;
    await lookAfterData(prNumber);
    await markPrepared(prNumber, data);
    await rememberLeft(prNumber, load);
    const firstDataMs = load.firstAt === null ? undefined : load.firstAt - began.getTime();
    await recordTimings(prNumber, { ...timings, ...(firstDataMs !== undefined ? { firstDataMs } : {}), dataMs: Date.now() - began.getTime() }, true);

    return data;
  };

  return { ...result, load, pendingData };
}

// Whether the preview already handed over works: what's wrong is told, not
// fixed, so its URL doesn't wait (#1586). It stays in its state.
async function checkLater(prNumber: number, up: { session: AppSession; url: string; vars: AppVars; sha: string }): Promise<PreviewCheck | undefined> {
  let checkMs = 0;
  const problems = await measure(
    () => checkPreview(prNumber, up.session, up.url, up.vars),
    (ms) => (checkMs = ms),
  );
  await recordTimings(prNumber, { checkMs });
  if (!problems) return undefined;

  const check = { problems, sha: up.sha };
  await patchPreview(prNumber, { check });

  return check;
}

// The result with its data and its check in it, for a caller that hands both over at
// once (an update that had to rebuild).
export async function withData(result: PreviewResult): Promise<PreviewResult> {
  const { pendingData, pendingCheck, load: _, ...rest } = result;
  const [data, check] = await Promise.all([pendingData?.(), pendingCheck?.()]);

  return { ...rest, ...(data ? { data } : {}), ...(check ? { check } : {}) };
}

// Stops the PR's preview and keeps its data (#898, part 4): its time ran
// out, another took its place, or ronin restarted under it. Unpublished,
// its ports stay its own, for the same URL when it comes back. False when
// it wasn't up. The caller holds the preview's lock.
export async function pausePreview(prNumber: number, why: NonNullable<PreviewState['pausedBy']>): Promise<boolean> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up') return false;

  for (const p of state.published ?? []) await unservePort(p.public);
  await appPause(state.dir);
  await patchPreview(prNumber, { status: 'paused', pausedAt: new Date().toISOString(), pausedBy: why }, ['liveProxy', 'held', 'preparing']);
  log.info(`preview pull request #${prNumber}: pausada (${why})`);

  return true;
}

// Unpublishes, stops and deletes the PR's preview, its data too; the
// workshop stays, for the PR's runs. Its variables go first, whatever
// happens to the rest. False when there was none.
export async function stopPreview(prNumber: number): Promise<boolean> {
  await dropPreviewVars(prNumber);
  const legacy = await takeDownLegacy(prNumber);
  const state = await readPreviewOf(prNumber);
  if (!state) return legacy;

  await takeDown(state.dir, state);
  await deletePreview(prNumber);
  await markWorkshopApp(state.dir, false);
  log.info(`preview pull request #${prNumber}: bajada`);

  return true;
}
