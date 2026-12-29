import { fetchBase } from './fetch-base.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import type { PreviewChange } from './change.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import type { RunApp } from '@platform/actions/executors.js';
import { checkoutAgent } from '@domains/runtime/app.js';
import type { AppSession, TemplateContext } from '@domains/runtime/types.js';
import { appStack } from '@domains/runtime/services.js';
import { HELP_FOOTER_MARKER } from '@platform/integrations/contract/change-body.js';
import { TEST_STEPS_TITLE } from '@platform/agents/prompts.js';
import { knowledgeForRun, parseLearned, saveLearned } from '@domains/knowledge/knowledge.js';
import type { KnowledgeForRun } from '@domains/knowledge/types.js';
import { previewTask } from '../prompts.js';
import { refreshWorkshop } from '@platform/agents/workshop.js';
import { config } from '@platform/config/config.js';
import { pieceLine, type DataPiece } from './answer.js';
import { previewDatabase, type PreviewDatabase } from './database.js';
import { DataLoad, shortError } from './load.js';
import { withOutputDir } from './output.js';
import { runEntry, saveData, savedData, stepsHash, stillServes, writtenBy, type ReadyData, type SavedData, type SavedEntry } from './saved.js';
import { dataPlan, seedIsEnough, type DataPlan, type DataScript } from './script.js';
import { measure } from './timings.js';
import { writeData, type FailedRow } from './write.js';
import { previewVarsOf } from '@domains/runtime/preview-vars.js';
import type { DataTimings, PreviewData } from '../types.js';

// `usar`: when the base seed was already enough, the records to try the PR
// with — nothing was prepared. The agent answers with it as its last
// message, maybe in a code fence.
export function parsePreviewData(raw: string): { preparado: string[]; noPreparado: string[]; base?: string[] } {
  const parsed = answerObject(raw) as { preparado?: unknown; noPreparado?: unknown; usar?: unknown } | undefined;
  if (!parsed) throw new Error(`la respuesta no tiene el JSON de los datos: ${raw.trim().slice(0, 120)}`);
  const base = stringLines(parsed.usar);
  return { preparado: stringLines(parsed.preparado), noPreparado: stringLines(parsed.noPreparado), ...(base.length ? { base } : {}) };
}

// What adjusting the data answers (adjust.ts): what changed, and the data
// as it is now.
export function parseAdjustedData(raw: string): { ajustado: string[]; preparado: string[]; noPreparado: string[] } {
  const { preparado, noPreparado } = parsePreviewData(raw);

  return { ajustado: stringLines(answerObject(raw)?.ajustado), preparado, noPreparado };
}

// What a run learned of the app, on the commit it worked on (#437).
export async function keepLearned(appName: string, raw: string, commit: string): Promise<void> {
  await saveLearned(appName, parseLearned(answerObject(raw)?.bitacora), { commit, use: 'previews' });
}

// The JSON object of an answer: all of it, or from its first { to its last }.
const answerObject = (raw: string) => parseJsonObject(raw) ?? parseJsonObject(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));

const parseJsonObject = (raw: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

// The app's bitácora for a preview's run, when its previews use it (#437):
// the index, and in `dir` the detail.
export async function knowledgeForPreview(appName: string, dir?: string): Promise<{ knowledge?: KnowledgeForRun }> {
  const knowledge = await knowledgeForRun(appName, dir, 'previews');
  return knowledge ? { knowledge } : {};
}

const stringLines = (value: unknown) =>
  Array.isArray(value) ? value.filter((l): l is string => typeof l === 'string' && l.trim() !== '').map((l) => l.trim()) : [];

// The app's stack for app.exec. What a container writes in the checkout
// goes back to the agent's user, when the checkout is its own; what comes
// back has none of the values of the preview's variables.
// `onWrite`: gets the SQL that changed something.
export async function previewStack(dir: string, prNumber: number, onWrite?: (entry: SavedEntry) => void): Promise<RunApp> {
  const stack = appStack(dir, await checkoutAgent(dir), () => previewVarsOf(prNumber));
  if (!onWrite) return stack;

  return {
    async exec(service, command, oneOff, stdin) {
      const ran = await stack.exec(service, command, oneOff, stdin);
      const written = ran.exitCode === 0 ? writtenBy({ service, command, oneOff, ...(stdin !== undefined ? { stdin } : {}) }) : null;
      if (written) onWrite(written);

      return ran;
    },
  };
}

export function describeServices(ctx: TemplateContext): string {
  const compose = Object.entries(ctx.ports).flatMap(([service, byTarget]) =>
    Object.entries(byTarget).map(([target, port]) => `- ${service}:${target} → http://127.0.0.1:${port}`),
  );
  const named = Object.entries(ctx.port).map(([name, port]) => `- ${name} → http://127.0.0.1:${port}`);
  return [...compose, ...named].join('\n');
}

// The cheat sheet ronin appends to its own PRs says nothing about the data.
export const ownBody = (body: string) => body.split(HELP_FOOTER_MARKER)[0];

// What a new preview's data comes from: the SQL kept for this PR, when it's
// still what it needs; what dataPlan says otherwise.
async function dataSource(prNumber: number, appName: string, body: string, instruction?: string): Promise<{ plan: DataPlan; saved: SavedData | null }> {
  const own = ownBody(body);
  const plan = dataPlan(own, { ...(instruction ? { instruction } : {}), always: config.previewPrepareDataAlways });
  const saved = await savedData(prNumber, appName).catch((error) => {
    log.error(`preview pull request #${prNumber}: no se pudo leer el SQL de sus datos`, error);
    return null;
  });
  const serves = saved && stillServes(saved, { stepsHash: stepsHash(own), seedOnly: seedIsEnough(own), ...(instruction ? { instruction } : {}) });

  return { plan, saved: serves ? saved : null };
}

// The data of a new preview that has nothing to run: the PR asks for
// nothing beyond the base seed, and neither did anybody. Null when the SQL
// kept, the PR's script or an agent has to.
export async function seedOnlyData(prNumber: number, appName: string, body: string, instruction?: string): Promise<PreviewData | null> {
  const { plan, saved } = await dataSource(prNumber, appName, body, instruction);

  return plan.kind === 'seed' && !saved ? { preparado: [], noPreparado: [], seedOnly: true } : null;
}

// What the PR changes against its base.
export async function prDiff(pr: Pick<PreviewChange, 'base' | 'headSha'>): Promise<{ mergeBase: string; stat: string }> {
  const git = async (...args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath })).stdout.trim();
  await fetchBase(pr.base);
  const mergeBase = await git('merge-base', `origin/${pr.base}`, pr.headSha);

  return { mergeBase, stat: await git('diff', '--stat', mergeBase, pr.headSha) };
}

// Where the data goes: the app's stack, with its database up.
export type DataHome = Pick<AppSession, 'dir' | 'app' | 'appName'>;

// With its base seeds in: leaves the data that exercises
// the change, from «Cómo probar» and what the requester asked for. Written
// in one go when the app has a Postgres (write.ts); an agent on the stack
// otherwise. Never fails the preview: an app without the extra data is still
// worth handing over. `timings`: where it leaves how long its script and
// agents took.
export async function prepareData(opts: {
  prNumber: number;
  pr: Pick<PreviewChange, 'title' | 'body' | 'base' | 'headSha' | 'branch'>;
  // Where it goes: its database is enough for most of it, with the app still
  // coming up. `up`: the app, for what needs it.
  session: DataHome | AppSession;
  up?: Promise<AppSession>;
  // Who's trying the preview sees it go in here.
  load?: DataLoad;
  instruction?: string;
  timings?: DataTimings;
}): Promise<PreviewData> {
  const load = opts.load ?? new DataLoad();
  try {
    return await prepared({ ...opts, load });
  } finally {
    load.end();
  }
}

async function prepared(opts: PrepareOptions): Promise<PreviewData> {
  const { prNumber, pr, session, instruction, load } = opts;
  const timings = opts.timings ?? {};
  const { dir } = session;
  const { plan, saved } = await dataSource(prNumber, session.appName, pr.body, instruction);
  if (plan.kind === 'seed' && !saved) {
    log.info(`preview pull request #${prNumber}: se prueba con los seeds base, sin agente`);

    return { preparado: [], noPreparado: [], seedOnly: true };
  }

  try {
    if (saved)
      return await measure(
        () => {
          load.saved = true;

          return replayed(opts, saved);
        },
        (ms) => (timings.dataScriptMs = ms),
      );

    // The PR's own data script (#898, part 5b), of one opened before ronin
    // kept the SQL itself: run as is, no agent.
    const script = plan.kind === 'script' ? plan.script : null;
    if (script) await opts.up;
    const ran = script
      ? await measure(
          () => runDataScript(prNumber, dir, script),
          (ms) => (timings.dataScriptMs = ms),
        )
      : null;
    if (script && ran?.ok) {
      const data = { preparado: scriptData(script), noPreparado: [] };
      load.tell(data.preparado);
      await keep(opts, [{ sql: script.sql, via: { service: script.service, command: script.command, oneOff: false } }], data);

      return data;
    }

    const failure = ran && !ran.ok ? ran.output : undefined;

    return await measure(
      async () => (await writtenData(opts, script && failure ? { script, failure } : null)) ?? (await exploredData(opts, failure)),
      (ms) => (timings.dataAgentMs = ms),
    );
  } catch (error) {
    if (load.cut) return { preparado: [], noPreparado: [] };

    log.error(`preview pull request #${prNumber}: no se pudieron preparar los datos`, error);

    return { error: (error as Error).message.split('\n')[0]!.slice(0, 300) };
  }
}

const scriptData = (script: DataScript) => (script.data.length > 0 ? script.data : [`Lo que pide «${TEST_STEPS_TITLE}»`]);

type PrepareOptions = Parameters<typeof prepareData>[0] & { load: DataLoad };

// In one go; null when the app's database can't be read that way.
async function writtenData(opts: PrepareOptions, broken: { script: DataScript; failure: string } | null): Promise<PreviewData | null> {
  const { prNumber, pr, session, instruction, load } = opts;
  const db = await previewDatabase(session.dir);
  if (!db) return null;

  const written = await writeData({
    prNumber,
    pr,
    body: ownBody(pr.body),
    session,
    db,
    load,
    ...(instruction ? { instruction } : {}),
    ...(broken ? { failed: [brokenScript(load, broken)] } : {}),
    ...(await knowledgeForPreview(session.appName)),
  });

  if (!written) return null;

  await keep(opts, written.pieces.map(entryOf), written.data);

  return written.data;
}

const brokenScript = (load: DataLoad, { script, failure }: { script: DataScript; failure: string }): FailedRow => {
  const piece = { what: scriptData(script).join('; '), sql: script.sql };

  return { id: load.add(piece), piece, error: failure };
};

// For the next time it comes up from scratch. Never fails the data. Cut
// before anything was in, there's nothing to keep.
async function keep(opts: PrepareOptions, entries: SavedEntry[], data: ReadyData): Promise<void> {
  if (opts.load.cut === 'drop' || (opts.load.cut && !entries.length)) return;

  const { prNumber, pr, session, instruction } = opts;
  await saveData(prNumber, session.appName, { stepsHash: stepsHash(ownBody(pr.body)), instruction: instruction?.trim() || null, entries, data }).catch(
    (error) => log.error(`preview pull request #${prNumber}: no se pudo guardar el SQL de sus datos`, error),
  );
}

export const entryOf = ({ change: _, ...piece }: DataPiece): SavedEntry => piece;

const CHAT_ENTRY = 'Lo que se cambió desde el chat';

const pieceOf = ({ what = CHAT_ENTRY, via, ...entry }: SavedEntry): DataPiece => ({ ...entry, what, sql: entry.sql || via!.command });

// The SQL kept, run again on the new base. What fails now (the schema moved
// on) goes to the agent, and only that.
async function replayed(opts: PrepareOptions, saved: SavedData): Promise<PreviewData> {
  const { prNumber, pr, session, load } = opts;
  const db = await previewDatabase(session.dir);
  const { done, failed } = await replay(session.dir, db, saved.entries, load);
  log.info(`preview pull request #${prNumber}: ${done.length} de ${saved.entries.length} datos guardados corrieron otra vez, sin agente`);
  const { seedOnly: _, ...data } = saved.data;
  if (load.cut) {
    const now = { ...data, preparado: done.filter((e) => e.what).map((e) => pieceLine(pieceOf(e))) };
    if (load.cut !== 'drop') await saveAgain(opts, { ...saved, entries: done, data: now });

    return now;
  }
  if (failed.length === 0) return saved.entries.length > 0 && data.preparado.length === 0 && !data.base ? { ...data, preparado: [CHAT_ENTRY] } : data;

  const lines = new Set(failed.map(({ piece }) => pieceLine(piece)));
  const kept = { ...data, preparado: data.preparado.filter((line) => !lines.has(line)) };
  const again = db
    ? await writeData({ prNumber, pr, body: ownBody(pr.body), session, db, load, failed }).catch((error) => {
        log.error(`preview pull request #${prNumber}: no se pudieron corregir los datos guardados`, error);
        return null;
      })
    : null;
  if (!again) {
    for (const { id, ...f } of failed) load.fail(id, f);

    return { ...kept, noPreparado: [...kept.noPreparado, ...failed.map(({ piece, error }) => `${piece.what}: ${shortError(error)}`)] };
  }

  const now = { ...kept, preparado: [...kept.preparado, ...again.data.preparado], noPreparado: [...kept.noPreparado, ...again.data.noPreparado] };
  await saveAgain(opts, { ...saved, entries: [...done, ...again.pieces.map(entryOf)], data: now });

  return now;
}

const saveAgain = ({ prNumber, session }: PrepareOptions, saved: SavedData) =>
  saveData(prNumber, session.appName, saved).catch((error) => log.error(`preview pull request #${prNumber}: no se pudo guardar el SQL de sus datos`, error));

// Each entry in its row: all of them are known from the start.
async function replay(dir: string, db: PreviewDatabase | null, entries: SavedEntry[], load: DataLoad): Promise<{ done: SavedEntry[]; failed: FailedRow[] }> {
  const done: SavedEntry[] = [];
  const failed: FailedRow[] = [];
  const rows = new Map<string, string>();
  const waiting = entries.map((entry) => {
    const piece = pieceOf(entry);
    // One that went on after being corrected goes on in its row.
    const id = (entry.from && rows.get(piece.what)) || load.add(piece);
    rows.set(piece.what, id);

    return { entry, piece, id };
  });

  for (const { entry, piece, id } of waiting) {
    const ran = await load.run(id, piece, (n) => runEntry(dir, db, entry, n));
    if (!ran) break;

    if (!('error' in ran)) {
      const { times } = ran.piece;
      done.push({ ...entry, ...(times ? { times } : {}), ...(entry.what ? { what: ran.piece.what } : {}) });
    } else {
      if (ran.done && ran.done > (piece.from ?? 0)) done.push({ ...entry, times: ran.done });
      failed.push({ ...ran, id });
      load.again(id);
    }
  }

  return { done, failed };
}

// By an agent on the app's stack, which finds out what it needs.
async function exploredData(opts: PrepareOptions, scriptFailure: string | undefined): Promise<PreviewData> {
  const { prNumber, pr, instruction, load } = opts;
  const session = 'baseUrl' in opts.session ? opts.session : await opts.up;
  if (!session) throw new Error('la aplicación no está arriba');

  const { dir } = session;
  try {
    const raw = await withOutputDir(prNumber, 'data', async (out) =>
      runAgentTask({
        signal: load.signal,
        ...previewTask({
          type: 'prepare-preview-data',
          prNumber,
          checkoutDir: dir,
          title: pr.title,
          body: ownBody(pr.body),
          ...(instruction ? { instruction } : {}),
          diff: await prDiff(pr),
          appName: session.appName,
          appPath: session.app.path,
          outputDir: out,
          ...(scriptFailure ? { scriptFailure } : {}),
          ...(await knowledgeForPreview(session.appName, out)),
          baseUrl: session.baseUrl,
          services: describeServices(session.ctx),
          app: await previewStack(dir, prNumber),
          users: session.app.users,
        }),
      }),
    );
    const data = parsePreviewData(raw);
    load.tellAll(data);
    await keepLearned(session.appName, raw, pr.headSha);

    return data;
  } finally {
    // The agent is told never to touch the code, and the dev server is
    // serving it: make sure of it, back to the branch on origin, if no run
    // is working in the workshop (#898). Ignored files (node_modules) stay.
    await refreshWorkshop(dir, pr.branch, `preview #${prNumber}`).catch((error) =>
      log.error(`preview pull request #${prNumber}: no se pudo limpiar el checkout`, error),
    );
  }
}

// Runs the PR's data script in its service, in one go: a transaction, so
// a failure leaves nothing half done. What it printed when it failed, for
// the agent that takes over.
async function runDataScript(prNumber: number, dir: string, script: DataScript): Promise<{ ok: true } | { ok: false; output: string }> {
  try {
    const app = await previewStack(dir, prNumber);
    const { exitCode, output } = await app.exec(script.service, script.command, false, script.sql);
    log.info(`preview pull request #${prNumber}: script de datos del pull request ${exitCode === 0 ? 'corrido' : `falló (${exitCode})`}`);
    return exitCode === 0 ? { ok: true } : { ok: false, output: output.slice(-2_000) };
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo correr el script de datos del pull request`, error);
    return { ok: false, output: (error as Error).message.slice(0, 500) };
  }
}
