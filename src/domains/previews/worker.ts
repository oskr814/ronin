// One /preview (or /preview stop, or an update to a new commit) in its own
// process — started by the tick or an event handler (see preview.ts's
// launchPreviewWorker), never inside them: bringing an app up takes minutes.
// Takes the request as a JSON argument, holds the PR's preview lock while it
// runs, and answers the comment that asked for it — or the PR, for an
// update nobody asked for. Asked from the tablero (#446), it answers in its
// command instead, and so do the updates of a preview asked from there.
import { withCommands } from '@platform/commands/run-link.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import {
  acquirePreviewLock,
  adjustPreviewData,
  alreadyUp,
  releasePreviewLock,
  reloadBaseData,
  renderDataAdjusted,
  renderPreviewAlreadyUp,
  renderPreviewData,
  renderPreviewFailed,
  renderPreviewReady,
  renderPreviewStarting,
  renderPreviewUpdated,
  renderPreviewUpdateFailed,
  renderPreviewVarsFailed,
  renderReseeded,
  previewOrigin,
  readPreviewOf,
  reloadPreviewVars,
  restartServices,
  resumePreview,
  startPreview,
  stopPreview,
  updatePreview,
  waitPreviewLock,
  type PreviewData,
  type PreviewResult,
  type PreviewWorkerRequest,
} from './preview.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { getDb } from '@platform/db/db.js';
import { closeCommand } from '@platform/commands/close.js';
import { createCommand, endStage, noteCommand, startCommand, startStage } from '@platform/commands/store.js';
import { install } from '@platform/config/reach.js';
import { ensurePreviewChat } from './live-edit/launch.js';
import { commentOnPreviewChange, readPreviewChangeWaiting } from './preview/change.js';
import { renderCheck, renderReseedFailed } from './preview/replies.js';
import { DataLoad } from './preview/load.js';
import { retryDatum } from './preview/retry.js';
import { patchPreview } from './preview/state.js';
import { DataTalk, heedChat } from '@domains/chat/preview-talk.js';
import { stopEventHub } from '@platform/events/bus.js';
import { closeLeftLoads, tellData } from '@domains/chat/preview-data.js';
import type { AdjustedData } from './types.js';

const request = workerRequest<PreviewWorkerRequest>();

// The command it answers in: the one asked from the tablero, or, for an
// update of a preview asked from there, one of ronin's own made on its
// first answer.
let command: string | null = 'command' in request ? (request.command ?? null) : null;
// What went wrong, if something did: how its command ends.
let failure: string | null = null;

async function reply(body: string, failed = false): Promise<void> {
  if (failed) failure = body;
  const db = getDb();
  try {
    // In personal mode (#596) every preview is the dashboard's: its updates
    // never go to the PR, whatever its state says.
    const fromTablero = install().ownAccount || (await previewOrigin(request.prNumber)) === 'tablero';
    if (request.action === 'update' && !command && fromTablero) {
      command = (await createCommand(db, { repo: request.repo, number: request.prNumber, kind: 'preview-update', requestedBy: config.githubLogin })).command.id;
      await startCommand(db, command);
    }
    if (command && db) await noteCommand(db, command, body);
    else if (request.action === 'update') await commentOnPreviewChange(request.prNumber, body);
  } catch (error) {
    log.error(`preview pull request #${request.prNumber}: no se pudo responder`, error);
  }
}

// Each try at bringing the app up, on its command: what its run's transcript
// shows between its agents. Like an answer, one that can't be kept never
// fails the preview.
const stages = {
  start: async (text: string) => {
    if (command) await startStage(getDb(), command, { kind: 'app-up', text }).catch(notKept);
  },
  end: async (error?: string) => {
    if (command) await endStage(getDb(), command, error).catch(notKept);
  },
};
const notKept = (error: unknown) => log.error(`preview pull request #${request.prNumber}: no se pudo guardar cómo va`, error);

// Its change, waiting for GitHub's limit. An update nobody asked for doesn't say it waits.
const readChange = () =>
  readPreviewChangeWaiting(request.prNumber, async () => {
    if (request.action !== 'update') await reply('⏳ GitHub limitó las consultas por unos minutos. Esto sigue solo cuando vuelva a responder.');
  });

// A push that lands while an update runs finds the lock taken: once this one
// is done, the PR's head is read again and one more pass catches up with
// it. Bounded, so a PR pushed to nonstop leaves the rest to the sweep.
const MAX_UPDATE_PASSES = 3;

async function update(): Promise<void> {
  for (let pass = 0; pass < MAX_UPDATE_PASSES; pass++) {
    const pr = await readChange();
    if (pr.state !== 'open' || pr.fromFork) return;
    let outcome;
    try {
      outcome = await updatePreview(request.prNumber, pr);
    } catch (error) {
      log.error(`preview pull request #${request.prNumber}: no se pudo actualizar`, error);
      await reply(renderPreviewUpdateFailed(error as Error), true);
      return;
    }
    if (!outcome || outcome.kind === 'current') return;
    const said = renderPreviewUpdated(outcome);
    if (said) await reply(said);
    // Held, it stays where it is: another pass would only say it again.
    if (outcome.kind === 'held') return;
  }
}

// The app again with its variables (#1162). One that fails stays where it
// is: giving them again, or bringing it up from scratch, is the person's.
async function vars(): Promise<void> {
  try {
    const done = await reloadPreviewVars(request.prNumber);
    await reply(
      done === null
        ? 'Las variables quedaron guardadas: se usan la próxima vez que se levante la preview.'
        : done
          ? '🔄 La preview se reinició con sus variables nuevas, en la misma URL y con los mismos datos.'
          : 'La preview ya tenía esas variables.',
    );
  } catch (error) {
    log.error(`preview pull request #${request.prNumber}: no se pudo reiniciar con sus variables`, error);
    await reply(renderPreviewVarsFailed(error as Error), true);
  }
}

// Its services that went down, again (#1564): asked from its panel.
async function restart(): Promise<void> {
  try {
    const started = await restartServices(request.prNumber);
    await reply(
      started === null
        ? 'La preview ya no está arriba: sus servicios arrancan al reanudarla.'
        : started.length
          ? `🔄 Se volvió a arrancar ${started.map((name) => `\`${name}\``).join(', ')}, con los mismos datos.`
          : 'Los servicios de la preview ya estaban arriba.',
    );
  } catch (error) {
    log.error(`preview pull request #${request.prNumber}: no se pudieron volver a arrancar sus servicios`, error);
    await reply(`No se pudo volver a arrancar. ${(error as Error).message.split('\n')[0]!.slice(0, 300)}`, true);
  }
}

// Its base data again, by its own code (#1586).
async function reseed(): Promise<void> {
  try {
    const done = await reloadBaseData(request.prNumber, await readChange());
    await reply(renderReseeded(done), done.kind !== 'done');
  } catch (error) {
    log.error(`preview pull request #${request.prNumber}: no se pudieron recargar sus datos base`, error);
    await reply(renderReseedFailed(error as Error), true);
  }
}

// What someone asks of its data (#1073), on the app as it is.
async function adjustData(text: string): Promise<void> {
  const load = new DataLoad();
  const pr = await readChange();
  const adjusted = await told('adjust', load, () => adjustPreviewData(request.prNumber, pr, text, load));
  if (!adjusted) {
    await reply('La preview ya no está arriba: sus datos se ajustan cuando vuelva a estarlo.', true);
    return;
  }

  await reply(renderDataAdjusted(adjusted), 'error' in adjusted);
}

// Loads data while its conversation tells it, and may stop it.
async function told<T extends PreviewData | AdjustedData | null | undefined>(kind: 'start' | 'adjust', load: DataLoad, run: () => Promise<T>): Promise<T> {
  const db = getDb();
  const place = {
    db,
    repo: request.repo,
    pr: request.prNumber,
    ...('conversation' in request && request.conversation ? { conversation: request.conversation } : {}),
  };
  const talk = db ? await DataTalk.open(place, kind, load) : null;
  const deaf = db ? heedChat(place, load) : () => {};
  let ended: PreviewData | AdjustedData = { error: 'la preview ya no está arriba' };
  try {
    const data = await run();
    if (data) ended = data;

    return data;
  } catch (error) {
    ended = { error: (error as Error).message };
    throw error;
  } finally {
    deaf();
    await talk?.end(ended);
  }
}

// A datum that failed, again: its row says how it ends.
async function retryData(conversation: string, row: string): Promise<void> {
  const place = { db: getDb(), repo: request.repo, pr: request.prNumber, conversation };
  const found = await DataTalk.reopen(place, row);
  if (!found) return;

  const { talk } = found;
  const deaf = heedChat(place, talk.load);
  try {
    await retryDatum(request.prNumber, await readChange(), talk.load, found.row);
  } finally {
    deaf();
    await talk.end();
  }
}

async function run(): Promise<void> {
  if (request.action === 'retry-data') {
    await retryData(request.conversation, request.row);
    return;
  }
  if (request.action === 'data') {
    await adjustData(request.text);
    return;
  }
  if (request.action === 'reseed') {
    await reseed();
    return;
  }
  if (request.action === 'vars') {
    await vars();
    return;
  }
  if (request.action === 'restart') {
    await restart();
    return;
  }
  if (request.action === 'update') {
    await update();
    return;
  }
  if (request.action === 'stop') {
    await reply((await stopPreview(request.prNumber)) ? '🛑 Bajé la preview de este pull request.' : 'Este pull request no tiene una preview levantada.');
    return;
  }
  const pr = await readChange();
  if (pr.state !== 'open') {
    await reply('Este pull request ya no está abierto, no levanto una preview.', true);
    return;
  }
  // Same rule as everywhere else in ronin: a fork's code never runs here.
  if (pr.fromFork) {
    await reply('No levanto previews de pull requests que vienen de un fork: su código no corre en el runner.', true);
    return;
  }
  const current = await readPreviewOf(request.prNumber);
  const args = request.args?.trim() || undefined;
  // Up already, and nobody asked for a new base: its data stays (#1073).
  if (!request.fresh && alreadyUp(current, pr.headSha, args)) {
    await reply(renderPreviewAlreadyUp(current!));
    return;
  }

  // A paused one comes back with its data (#898, part 4), unless what's
  // asked of it is different.
  if (!request.fresh && current?.status === 'paused' && (!args || args === current.args)) {
    await reply(`⏳ Reanudando la preview con sus datos, en \`${pr.headSha.slice(0, 7)}\`. Te aviso aquí cuando esté.`);
    const resumed = await resumePreview(request.prNumber, pr);
    if (resumed) {
      await handOver(resumed);
      return;
    }
  }
  await reply(renderPreviewStarting(pr.headSha));
  await handOver(await startPreview(request.prNumber, pr, request.args, { stages, ...(command ? { origin: 'tablero' as const } : {}) }), true);
}

// The URL first, as soon as the app is up (#898, part 5), and the data
// after, in a second answer: what was prepared.
async function handOver(result: PreviewResult, isNew = false): Promise<void> {
  await reply(renderPreviewReady(result, config.githubLogin, config.previewTtlMinutes));
  // Theirs from now on, whoever's it was (#1084).
  const by = request.action === 'up' ? request.by : undefined;
  if (by)
    await patchPreview(request.prNumber, { by }).catch((error) => log.error(`preview pull request #${request.prNumber}: no se guardó quién la levantó`, error));
  // With its chat (#898, part 6c); if it can't start now, the sweep tries.
  const db = getDb();
  if (db)
    await ensurePreviewChat(db, request.repo, request.prNumber, by).catch((error) =>
      log.error(`preview pull request #${request.prNumber}: no arrancó su chat`, error),
    );
  // What doesn't work in it, said when it's known: the URL is already theirs.
  const checked = async () => {
    const check = await result.pendingCheck?.();
    if (check) await reply(renderCheck(check).join('\n'));
  };
  await Promise.all([loadData(result, isNew), checked()]);
}

async function loadData({ load, pendingData, data: seeded }: PreviewResult, isNew: boolean): Promise<void> {
  // Nothing to load beyond the base data: said once, on a new preview.
  if (!load || !pendingData) {
    if (isNew && seeded && !('error' in seeded) && seeded.seedOnly) await told('start', new DataLoad(), async () => seeded);
    return;
  }

  const data = await told('start', load, pendingData);
  if (data) await reply(renderPreviewData(data));
}

async function main(): Promise<void> {
  const db = getDb();
  if (command && db)
    await startCommand(db, command).catch((error) =>
      log.error(`preview pull request #${request.prNumber}: no se pudo marcar el comando ${command} como empezado`, error),
    );
  try {
    await withCommands(command ? [command] : [], () =>
      withProductRepo(request.repo, async () => {
        // New variables wait for whoever has it: it may have read the ones
        // before. So does what's asked of the data, which isn't lost.
        if (request.action === 'data' && db) tellData(db, request.repo, request.prNumber, 'move');
        const locked =
          request.action === 'retry-data' ||
          request.action === 'vars' ||
          request.action === 'data' ||
          request.action === 'reseed' ||
          request.action === 'restart'
            ? await waitPreviewLock(request.prNumber)
            : await acquirePreviewLock(request.prNumber);
        if (!locked) {
          // The update that holds the lock reads the PR's head again before it
          // lets go (see update), so this commit isn't lost.
          if (request.action !== 'update' && request.action !== 'retry-data')
            await reply('Ya estoy trabajando en la preview de este pull request. Espera a que termine y vuelve a pedirla.', true);
          return;
        }
        try {
          if (db && request.action !== 'retry-data')
            await closeLeftLoads(db, request.repo, { busy: async (pr) => pr !== request.prNumber, quietMs: 0 }).catch((error) =>
              log.error(`preview pull request #${request.prNumber}: no se pudo cerrar una carga cortada`, error),
            );
          await run();
        } catch (error) {
          log.error(`preview pull request #${request.prNumber} falló`, error);
          await reply(renderPreviewFailed(error as Error), true);
        } finally {
          await releasePreviewLock(request.prNumber);
        }
      }),
    );
  } catch (error) {
    failure ??= (error as Error).message;
    throw error;
  } finally {
    // Its connection would keep the process up.
    await stopEventHub();
    if (command && db)
      await closeCommand(db, command, failure ? { error: failure } : {}).catch((error) =>
        log.error(`preview pull request #${request.prNumber}: no se pudo cerrar el comando ${command}`, error),
      );
  }
}

runWorker('preview-worker', main);
