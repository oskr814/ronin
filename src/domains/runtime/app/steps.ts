import { join } from 'node:path';
import { log } from '@platform/logger.js';
import { host } from '@platform/host/host.js';
import { renderTemplate } from '@domains/runtime/manifest.js';
import type { AppStep, TemplateContext, AppState } from '@domains/runtime/types.js';
import { appEnv } from './env.js';
import { readyWithDone, whyDown } from './health.js';
import { keepImages } from './images.js';
import { inBox, pidFileOf, stopInBox } from '@domains/runtime/box/box.js';
import { composeArgs, logOf, stateDirOf, writeState } from './state.js';
import { composeVars, maskError, type AppVars } from './vars.js';

const NOT_LISTENING_MS = 200;
const BOX_ASK_MS = 250;

const REDIRECTS_MAX = 10;

// What the page answers, with the redirects within the app followed: the page
// it goes to may still be building. One that goes elsewhere is an answer
// already: an app that redirects with its whole address names the public one
// (box/proxy.ts), which nothing publishes until the app is up.
async function answerOf(url: string): Promise<Response> {
  const signal = AbortSignal.timeout(10_000);
  let at = url;
  let response = await fetch(at, { redirect: 'manual', signal });
  for (let i = 0; i < REDIRECTS_MAX && response.status >= 300 && response.status < 400; i++) {
    const location = response.headers.get('location');
    const next = location === null ? null : URL.parse(location, at);
    if (next?.origin !== new URL(at).origin) break;

    at = next.href;
    response = await fetch(at, { redirect: 'manual', signal });
  }

  return response;
}

// Any answer below 500 counts as up: a 404 on "/" still means the server is
// listening, which is all a readiness check needs.
export async function waitForUrl(url: string, timeoutMs: number, intervalMs = 2000, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      const response = await answerOf(url);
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

export interface StepRun {
  appName: string;
  dir: string;
  state: AppState;
  ctx: TemplateContext;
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
  if ('compose' in step) return 'compose';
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
  const { appName, dir, state, ctx, logFile, vars } = run;
  if ('compose' in step) {
    log.info(`app ${appName}: docker compose up (${state.project})`);
    try {
      await host().runLogged(`docker ${composeArgs(state).join(' ')} up -d --build --wait --wait-timeout 300`, {
        cwd: dir,
        env: appEnv(composeVars(vars)),
        logFile,
        timeoutMs: 20 * 60_000,
      });
    } catch (error) {
      if (!(await readyWithDone(dir))) throw new Error(`${(error as Error).message}${await whyDown(dir, vars)}`);
    }
    await keepImages(state, vars);
  } else if ('run' in step) {
    log.info(`app ${appName}: ${stepLabel(step)}`);
    const seconds = step.timeoutSeconds ?? 600;
    const { command, env } = inBox(state, dir, step.run, vars, { timeoutSeconds: seconds });
    await host().runLogged(command, { cwd: dir, env, logFile, timeoutMs: (seconds + 30) * 1000, shown: step.run });
  } else if ('start' in step) {
    await startInBox(step, run);
  } else {
    const url = renderTemplate(step.wait, ctx);
    log.info(`app ${appName}: esperando ${step.name ?? url}`);
    // The door of a box answers for an app that isn't up yet: asking is cheap.
    await waitForUrl(url, (step.timeoutSeconds ?? 300) * 1000, BOX_ASK_MS, run.signal);
  }
}
