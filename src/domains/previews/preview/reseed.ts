import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { config } from '@platform/config/config.js';
import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import { appReseed } from '@domains/runtime/app.js';
import { APP_MANIFEST_FILE, parseAppManifest } from '@domains/runtime/manifest.js';
import { hasBaseData } from '@domains/runtime/seed-steps.js';
import { readPreviewVars } from '@domains/runtime/preview-vars.js';
import type { PreviewData } from '../types.js';
import type { PreviewChange } from './change.js';
import { prepareData } from './data.js';
import { markPrepared, patchPreview, previewManifestPath, readPreviewOf, recordTimings } from './state.js';
import { lookAfterData } from './watch.js';

export type Reseeded = { kind: 'done'; data?: PreviewData } | { kind: 'down' } | { kind: 'no-seed' };

// The base data of a preview up, loaded again by the pull request's own code
// (#1586): for a branch older than the shared copy, or data that got broken.
// Its database starts empty, so what was changed by hand goes, and the data
// kept for the pull request goes back on top. Nobody else's preview changes.
export async function reloadBaseData(prNumber: number, pr: PreviewChange): Promise<Reseeded> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up') return { kind: 'down' };

  const app = parseAppManifest(await host().fs.readFile(await previewManifestPath(state.dir), 'utf8')).apps[state.appName];
  if (!app) throw new Error(`el ${APP_MANIFEST_FILE} ya no define la aplicación "${state.appName}"`);
  if (!hasBaseData(app)) return { kind: 'no-seed' };

  const began = new Date();
  const { vars, version } = await readPreviewVars(prNumber);
  await patchPreview(prNumber, { preparing: true });
  try {
    const session = await appReseed(state.dir, app, vars);
    await patchPreview(prNumber, { varsVersion: version, timings: { kind: 'reseed', at: began.toISOString(), steps: session.steps ?? [] } }, ['crashed']);
    const data = config.previewPrepareData
      ? await withRunGroup(previewRunGroup(prNumber, began), () =>
          prepareData({ prNumber, pr, session, ...(state.instruction ? { instruction: state.instruction } : {}) }),
        )
      : undefined;
    await markPrepared(prNumber, data);
    await recordTimings(prNumber, { dataMs: Date.now() - began.getTime() }, true);
    log.info(`preview pull request #${prNumber}: datos base cargados otra vez`);

    return { kind: 'done', ...(data ? { data } : {}) };
  } catch (error) {
    await markPrepared(prNumber);
    throw error;
  } finally {
    await lookAfterData(prNumber);
  }
}
