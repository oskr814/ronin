import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import { refreshWorkshop } from '@platform/agents/workshop.js';
import { APP_MANIFEST_FILE, parseAppManifest } from '@domains/runtime/manifest.js';
import { appRerun } from '@domains/runtime/app.js';
import type { AppSession } from '@domains/runtime/types.js';
import { readPreviewVars } from '@domains/runtime/preview-vars.js';
import { previewTask } from '../prompts.js';
import type { AdjustedData, PreviewData, PreviewState } from '../types.js';
import type { PreviewChange } from './change.js';
import { describeServices, entryOf, knowledgeForPreview, keepLearned, ownBody, parseAdjustedData, previewStack, prDiff } from './data.js';
import { previewDatabase } from './database.js';
import { withOutputDir } from './output.js';
import { addToSaved, savedData, type SavedEntry } from './saved.js';
import { markPrepared, patchPreview, previewManifestPath, readPreviewOf } from './state.js';
import { lookAfterData } from './watch.js';
import { pieceLine, writeData } from './write.js';

// What someone asks of the data of a preview that's up (#1073): corrected
// by a run with its stack, from what the data is now. The app stays up as
// it is, with no step run again and no seeds, unlike bringing the preview
// up from scratch.

// What the run starts from. A preparation that failed left nothing.
function previousOf(data: PreviewData | undefined): { preparado: string[]; noPreparado: string[] } {
  if (!data || 'error' in data) return { preparado: [], noPreparado: [] };

  return { preparado: [...(data.base ?? []), ...data.preparado], noPreparado: data.noPreparado };
}

// The app as it runs, with the manifest it came up with: no step, only
// whether it answers.
async function runningApp(prNumber: number, state: PreviewState): Promise<AppSession> {
  const used = await host().fs.readFile(await previewManifestPath(state.dir), 'utf8');
  const app = parseAppManifest(used).apps[state.appName];
  if (!app) throw new Error(`el ${APP_MANIFEST_FILE} ya no define la aplicación "${state.appName}"`);

  return appRerun(state.dir, app, [], (await readPreviewVars(prNumber)).vars);
}

type Adjusted = Exclude<AdjustedData, { error: string }>;

const SAVED_SQL_MAX = 40_000;

// In one go (write.ts, #1586). Null when it takes looking into the app.
async function writtenAdjust(prNumber: number, pr: PreviewChange, state: PreviewState, session: AppSession, request: string): Promise<Adjusted | null> {
  const db = await previewDatabase(session.dir);
  if (!db) return null;

  const previous = previousOf(state.data);
  const saved = await savedData(prNumber, session.appName).catch(() => null);
  const sql = (saved?.entries ?? [])
    .map((e) => [...(e.what ? [`-- ${e.what}`] : []), e.sql || e.via!.command].join('\n'))
    .join('\n\n')
    .slice(-SAVED_SQL_MAX);
  const written = await writeData({
    prNumber,
    pr,
    body: ownBody(pr.body),
    session,
    db,
    adjust: { request, previous, sql },
    ...(await knowledgeForPreview(session.appName)),
  });
  if (!written) return null;

  const gone = new Set(written.gone);
  const adjusted = {
    ajustado: written.pieces.map(pieceLine),
    preparado: [...previous.preparado.filter((line) => !gone.has(line)), ...written.data.preparado],
    noPreparado: [...previous.noPreparado.filter((line) => !gone.has(line)), ...written.data.noPreparado],
  };
  if (written.pieces.length > 0)
    await addToSaved(prNumber, session.appName, written.pieces.map(entryOf), { preparado: adjusted.preparado, noPreparado: adjusted.noPreparado });

  return adjusted;
}

// By an agent on the stack, which finds out what's wrong.
async function exploredAdjust(prNumber: number, pr: PreviewChange, state: PreviewState, session: AppSession, request: string): Promise<Adjusted> {
  const written: SavedEntry[] = [];
  // Its commit may live only in the workshop (changes not sent yet).
  const diff = await prDiff({ ...pr, headSha: state.sha }).catch(() => ({ mergeBase: `origin/${pr.base}`, stat: '' }));
  const raw = await withOutputDir(prNumber, 'adjust', async (outputDir) =>
    withRunGroup(previewRunGroup(prNumber), async () =>
      runAgentTask(
        previewTask({
          type: 'prepare-preview-data',
          prNumber,
          checkoutDir: session.dir,
          outputDir,
          title: pr.title,
          body: ownBody(pr.body),
          adjust: request,
          previous: previousOf(state.data),
          diff,
          appName: session.appName,
          appPath: session.app.path,
          ...(await knowledgeForPreview(session.appName, outputDir)),
          baseUrl: session.baseUrl,
          services: describeServices(session.ctx),
          app: await previewStack(session.dir, prNumber, (entry) => written.push(entry)),
          users: session.app.users,
        }),
      ),
    ),
  );
  const adjusted = parseAdjustedData(raw);
  // What it did through the app itself isn't in its SQL: only what is comes back.
  if (written.length > 0) await addToSaved(prNumber, session.appName, written, { preparado: adjusted.preparado, noPreparado: adjusted.noPreparado });
  await keepLearned(session.appName, raw, state.sha);

  return adjusted;
}

// Null when the preview isn't up. One that fails leaves the data it had.
// The caller holds the preview's lock.
export async function adjustPreviewData(prNumber: number, pr: PreviewChange, request: string): Promise<AdjustedData | null> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up') return null;

  await patchPreview(prNumber, { preparing: true });
  let kept: PreviewData | undefined;
  try {
    const session = await runningApp(prNumber, state);
    const adjusted = (await writtenAdjust(prNumber, pr, state, session, request)) ?? (await exploredAdjust(prNumber, pr, state, session, request));
    kept = { preparado: adjusted.preparado, noPreparado: adjusted.noPreparado };

    return adjusted;
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudieron ajustar los datos`, error);

    return { error: (error as Error).message.split('\n')[0]!.slice(0, 300) };
  } finally {
    await lookAfterData(prNumber);
    await markPrepared(prNumber, kept);
    // As after preparing the data: the agent never leaves the code touched.
    await refreshWorkshop(state.dir, pr.branch, `preview #${prNumber}`).catch((error) =>
      log.error(`preview pull request #${prNumber}: no se pudo limpiar el checkout`, error),
    );
  }
}

// Whether a preview asked again is the one that's up, on the same commit
// and for the same: there's nothing to bring up.
export function alreadyUp(state: PreviewState | null, headSha: string, args?: string): boolean {
  if (state?.status !== 'up' || state.held || state.sha !== headSha) return false;

  return !args || args === state.args;
}
