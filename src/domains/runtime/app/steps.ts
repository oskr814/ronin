import { join } from 'node:path';
import { getFreePort } from '@platform/git/worktree.js';
import { log } from '@platform/logger.js';
import { apartFrom, isClosed } from '@platform/agents/agent-user.js';
import { AGENT_ENV_KEYS } from '@platform/agents/sealed-env.js';
import { host } from '@platform/host/host.js';
import type { UserIds } from '@platform/host/as-user.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { namedPortsIn, publicizeTemplate, publicPortsIn, renderTemplate, usesCompose } from '@domains/runtime/manifest.js';
import { DATA_STEP } from '@domains/runtime/seed-steps.js';
import type { AppStep, TemplateContext, AppState, AppUpOptions } from '@domains/runtime/types.js';
import { stackCommand } from '@domains/runtime/confine.js';
import { appEnv } from './env.js';
import { readyWithDone, whyDown } from './health.js';
import { keepImages } from './images.js';
import { inBox, pidFileOf, stopInBox } from '@domains/runtime/box/box.js';
import { composeArgs, logOf, stateDirOf, writeState } from './state.js';
import { composeVars, hasVars, maskError, stepEnv, type AppVars } from './vars.js';

// How a step runs: as ronin, with appEnv; or, for an agent's checkout, as
// the agent's user with an environment built from scratch. A step there
// that uses the stack ({{compose}}) needs ronin's Docker: it goes through
// stackStep instead.
//
// With a person's variables (vars.ts), in a group apart (apartFrom): the
// agents of this checkout run as the same user, and can't read them. And in a
// repo that blocks: the app goes out to what it needs, its agents don't.
export function stepProcess(state: Pick<AppState, 'as'>, extra: Record<string, string>, vars?: AppVars): { env: NodeJS.ProcessEnv } & UserIds {
  if (!state.as) return { env: appEnv({ ...extra, ...composeVars(vars) }) };
  const env: NodeJS.ProcessEnv = {};
  for (const key of AGENT_ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, { HOME: state.as.home, USER: state.as.name, LOGNAME: state.as.name, CI: 'true', [APP_PROCESS_ENV]: '1' }, extra);

  return { env, ...(hasVars(vars) || isClosed(state.as) ? apartFrom(state.as) : { uid: state.as.uid, gid: state.as.gid }) };
}

const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

// A step of an agent's checkout that uses the stack, as ronin: only a
// command in one of its containers (confine.ts's stackCommand), each word
// quoted, so sh runs nothing but docker.
function stackStep(state: AppState, template: string, ctx: TemplateContext): string {
  return ['docker', ...composeArgs(state), ...stackCommand(template, ctx)].map(quote).join(' ');
}

const NOT_LISTENING_MS = 200;
const BOX_ASK_MS = 250;

// Any answer below 500 counts as up: a 404 on "/" still means the server is
// listening, which is all a readiness check needs.
export async function waitForUrl(url: string, timeoutMs: number, intervalMs = 2000, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (response.status < 500) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = (error as Error).message;
    }
    // Nothing listens yet: asking costs nothing, and it's up the moment it
    // is. One that answers with an error is working on it.
    await new Promise((r) => setTimeout(r, lastError.startsWith('HTTP') ? intervalMs : Math.min(intervalMs, NOT_LISTENING_MS)));
  }
  throw new Error(`${url} no respondió en ${Math.round(timeoutMs / 1000)}s (último error: ${lastError})`);
}

// Everything a template needs before it can render: its named ports, and —
// when the caller publishes the app on ports of its own — the public port
// of every `{{public.…}}` it references.
// One caller at a time: two steps that run at once and name the same port
// have to get the same one.
export async function reservePorts(templates: string[], ctx: TemplateContext, options: AppUpOptions): Promise<void> {
  const mine = (reserving.get(ctx) ?? Promise.resolve()).catch(() => {}).then(() => reserve(templates, ctx, options));
  reserving.set(ctx, mine);
  await mine;
}

const reserving = new WeakMap<TemplateContext, Promise<void>>();

async function reserve(templates: string[], ctx: TemplateContext, options: AppUpOptions): Promise<void> {
  for (const name of templates.flatMap(namedPortsIn)) {
    if (ctx.port[name] === undefined) ctx.port[name] = await getFreePort();
  }
  if (!options.publicPort) return;
  for (const local of templates.flatMap((t) => publicPortsIn(t, ctx))) {
    ctx.publicPorts ??= {};
    ctx.publicPorts[String(local)] ??= await options.publicPort(local);
  }
}

export interface StepRun {
  appName: string;
  dir: string;
  state: AppState;
  ctx: TemplateContext;
  options: AppUpOptions;
  logFile: string;
  vars?: AppVars;
  // Another step failed: a wait ends.
  signal?: AbortSignal;
  // Runs at the same time as others: what it prints goes to a log of its
  // own, and to the app's once it ends, so its failure doesn't tell another's.
  apart?: boolean;
}

// How a step is named in logs and in what a preview tells the PR.
export function stepLabel(step: AppStep): string {
  if ('compose' in step) return step.services ? DATA_STEP : 'compose';
  if ('run' in step) return step.name ?? step.run;
  if ('start' in step) return step.name;
  return step.name ?? step.wait;
}

// One step of the manifest, on the app's stack and ports. A `start` whose
// process is already running (appRerun) stops it first, so the step
// restarts it. What fails says so without the variables' values.
export async function runStep(step: AppStep, run: StepRun): Promise<void> {
  try {
    await (run.apart ? runApart(step, run) : runOne(step, run));
  } catch (error) {
    // Cut short by another step, as timeSteps knows it.
    if (run.signal?.aborted && error === run.signal.reason) throw error;

    throw maskError(error, run.vars);
  }
}

let logs = 0;

async function runApart(step: AppStep, run: StepRun): Promise<void> {
  const own = run.logFile.replace(/\.log$/, `.${++logs}.log`);
  await host().fs.writeFile(own, '');
  try {
    await runOne(step, { ...run, logFile: own });
  } finally {
    await host().fs.appendFile(run.logFile, await host().fs.readFile(own, 'utf8'));
    await host().fs.rm(own, { force: true });
  }
}

// Left running in the box, with docker's client here for its output and to
// tell when it ends.
async function startInBox(step: Extract<AppStep, { start: string }>, { appName, dir, state, vars }: StepRun): Promise<void> {
  const running = state.processes.find((p) => p.name === step.name);
  log.info(`app ${appName}: ${running ? 'reiniciando' : 'arrancando'} ${step.name}`);
  await stopInBox(state, step.name);
  if (running) await host().stopGroup(running.pid);

  const { command, env } = inBox(state, dir, step.start, vars, { pidFile: pidFileOf(step.name) });
  const pid = host().startLogged(command, { cwd: dir, env, logFile: join(await stateDirOf(dir), logOf(step.name)) });
  state.processes = [...state.processes.filter((p) => p !== running), { name: step.name, pid }];
  await writeState(dir, state);
}

async function runOne(step: AppStep, run: StepRun): Promise<void> {
  const { appName, dir, state, ctx, options, logFile, vars } = run;
  if ('compose' in step) {
    const only = step.ready ? ' --wait --wait-timeout 300' : step.services ? [' --wait --wait-timeout 300', ...step.services].join(' ') : '';
    log.info(`app ${appName}: docker compose up (${state.project}${step.services ? `: ${step.services.join(', ')}` : ''})`);
    try {
      await host().runLogged(`docker ${composeArgs(state).join(' ')} up -d --build${only}`, {
        cwd: dir,
        env: appEnv(composeVars(vars)),
        logFile,
        timeoutMs: 20 * 60_000,
      });
    } catch (error) {
      if (!step.ready) throw error;
      if (!(await readyWithDone(dir))) throw new Error(`${(error as Error).message}${await whyDown(dir, vars)}`);
    }
    if (!step.services) await keepImages(state, vars);
  } else if ('run' in step && state.box) {
    log.info(`app ${appName}: ${stepLabel(step)}`);
    const seconds = step.timeoutSeconds ?? 600;
    const { command, env } = inBox(state, dir, step.run, vars, { timeoutSeconds: seconds });
    await host().runLogged(command, { cwd: dir, env, logFile, timeoutMs: (seconds + 30) * 1000, shown: step.run });
  } else if ('run' in step) {
    await reservePorts([step.run, ...Object.values(step.env ?? {})], ctx, options);
    const own = Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => [k, renderTemplate(v, ctx)]));
    const env = stepEnv(step.env, own, vars);
    log.info(`app ${appName}: ${stepLabel(step)}`);
    const timeoutMs = (step.timeoutSeconds ?? 600) * 1000;
    if (state.as && usesCompose(step.run))
      await host().runLogged(stackStep(state, step.run, ctx), { cwd: dir, env: appEnv({ ...own, ...composeVars(vars) }), logFile, timeoutMs });
    else await host().runLogged(renderTemplate(step.run, ctx), { cwd: join(dir, step.cwd ?? '.'), ...stepProcess(state, env, vars), logFile, timeoutMs });
  } else if ('start' in step && state.box) {
    await startInBox(step, run);
  } else if ('start' in step) {
    // A no-op without a public host: {{public.…}} renders the same
    // loopback URL — see publicizeTemplate.
    if (state.as && usesCompose(step.start)) throw new Error(`en un checkout del agente, un proceso que queda corriendo no usa el stack: "${step.start}"`);
    const envTemplates = Object.entries(step.env ?? {}).map(([k, v]) => [k, publicizeTemplate(v)] as const);
    await reservePorts([step.start, ...envTemplates.map(([, v]) => v)], ctx, options);
    const own = Object.fromEntries(envTemplates.map(([k, v]) => [k, renderTemplate(v, ctx)]));
    const env = stepEnv(step.env, own, vars);
    const running = state.processes.find((p) => p.name === step.name);
    if (running) {
      log.info(`app ${appName}: reiniciando ${step.name}`);
      await host().stopGroup(running.pid);
      state.processes = state.processes.filter((p) => p !== running);
    } else {
      log.info(`app ${appName}: arrancando ${step.name}`);
    }
    const pid = host().startLogged(renderTemplate(step.start, ctx), {
      cwd: join(dir, step.cwd ?? '.'),
      ...stepProcess(state, env, vars),
      logFile: join(await stateDirOf(dir), logOf(step.name)),
    });
    state.processes.push({ name: step.name, pid });
    await writeState(dir, state);
  } else {
    await reservePorts([step.wait], ctx, options);
    const url = renderTemplate(step.wait, ctx);
    log.info(`app ${appName}: esperando ${step.name ?? url}`);
    // The door of a box answers for an app that isn't up yet: asking is cheap.
    await waitForUrl(url, (step.timeoutSeconds ?? 300) * 1000, state.box ? BOX_ASK_MS : undefined, run.signal);
  }
}
