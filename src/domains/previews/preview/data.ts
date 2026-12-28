import { activeRepo } from '@platform/agents/repo-context.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import type { PreviewChange } from './change.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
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
import { previewDatabase } from './database.js';
import { withOutputDir } from './output.js';
import { dataPlan, type DataScript } from './script.js';
import { measure } from './timings.js';
import { writeData } from './write.js';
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
export async function previewStack(dir: string, prNumber: number) {
  return appStack(dir, await checkoutAgent(dir), () => previewVarsOf(prNumber));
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

// The data of a new preview that needs no agent (dataPlan): «Cómo probar»
// asks for nothing beyond the base seed and nobody asked for more after
// /preview. Null when the PR's script or the agents have to run.
export function seedOnlyData(body: string, instruction?: string): PreviewData | null {
  const plan = dataPlan(ownBody(body), { ...(instruction ? { instruction } : {}), always: config.previewPrepareDataAlways });

  return plan.kind === 'seed' ? { preparado: [], noPreparado: [], seedOnly: true } : null;
}

// What the PR changes against its base.
export async function prDiff(pr: Pick<PreviewChange, 'base' | 'headSha'>): Promise<{ mergeBase: string; stat: string }> {
  const git = async (...args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath })).stdout.trim();
  await git('fetch', 'origin', pr.base);
  const mergeBase = await git('merge-base', `origin/${pr.base}`, pr.headSha);

  return { mergeBase, stat: await git('diff', '--stat', mergeBase, pr.headSha) };
}

// After the app is up with its base seeds: leaves the data that exercises
// the change, from «Cómo probar» and what the requester asked for. Written
// in one go when the app has a Postgres (write.ts); an agent on the stack
// otherwise. Never fails the preview: an app without the extra data is still
// worth handing over. `timings`: where it leaves how long its script and
// agents took.
export async function prepareData(opts: {
  prNumber: number;
  pr: Pick<PreviewChange, 'title' | 'body' | 'base' | 'headSha' | 'branch'>;
  session: AppSession;
  instruction?: string;
  timings?: DataTimings;
}): Promise<PreviewData> {
  const { prNumber, pr, session, instruction } = opts;
  const timings = opts.timings ?? {};
  const { dir } = session;
  const plan = dataPlan(ownBody(pr.body), { ...(instruction ? { instruction } : {}), always: config.previewPrepareDataAlways });
  if (plan.kind === 'seed') {
    log.info(`preview pull request #${prNumber}: se prueba con los seeds base, sin agente`);

    return { preparado: [], noPreparado: [], seedOnly: true };
  }

  try {
    // The PR's own data script (#898, part 5b), of one opened before ronin
    // kept the SQL itself: run as is, no agent.
    const script = plan.kind === 'script' ? plan.script : null;
    const ran = script
      ? await measure(
          () => runDataScript(prNumber, dir, script),
          (ms) => (timings.dataScriptMs = ms),
        )
      : null;
    if (script && ran?.ok) return { preparado: scriptData(script), noPreparado: [] };

    const failure = ran && !ran.ok ? ran.output : undefined;

    return await measure(
      async () => (await writtenData(opts, script && failure ? { script, failure } : null)) ?? (await exploredData(opts, failure)),
      (ms) => (timings.dataAgentMs = ms),
    );
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudieron preparar los datos`, error);

    return { error: (error as Error).message.split('\n')[0]!.slice(0, 300) };
  }
}

const scriptData = (script: DataScript) => (script.data.length > 0 ? script.data : [`Lo que pide «${TEST_STEPS_TITLE}»`]);

type PrepareOptions = Parameters<typeof prepareData>[0];

// In one go; null when the app's database can't be read that way.
async function writtenData(opts: PrepareOptions, broken: { script: DataScript; failure: string } | null): Promise<PreviewData | null> {
  const { prNumber, pr, session, instruction } = opts;
  const db = await previewDatabase(session.dir);
  if (!db) return null;

  const written = await writeData({
    prNumber,
    pr,
    body: ownBody(pr.body),
    session,
    db,
    ...(instruction ? { instruction } : {}),
    ...(broken ? { failed: [{ piece: { what: scriptData(broken.script).join('; '), sql: broken.script.sql }, error: broken.failure }] } : {}),
    ...(await knowledgeForPreview(session.appName)),
  });

  return written?.data ?? null;
}

// By an agent on the app's stack, which finds out what it needs.
async function exploredData(opts: PrepareOptions, scriptFailure: string | undefined): Promise<PreviewData> {
  const { prNumber, pr, session, instruction } = opts;
  const { dir } = session;
  try {
    const raw = await withOutputDir(prNumber, 'data', async (out) =>
      runAgentTask(
        previewTask({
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
      ),
    );
    const data = parsePreviewData(raw);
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
