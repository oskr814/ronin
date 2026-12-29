import { join } from 'node:path';
import { getFreePort } from '@platform/git/worktree.js';
import { log } from '@platform/logger.js';
import { host } from '@platform/host/host.js';
import { composeEnvTemplates, loadAppDefinition, renderTemplate } from '@domains/runtime/manifest.js';
import { dataServices, databasesIn, hasBaseData, isData, liveSteps, upSteps, withDatabaseHealth } from '@domains/runtime/seed-steps.js';
import type { AppDefinition, AppStep, TemplateContext, AppSession, AppState, AppUpOptions } from '@domains/runtime/types.js';
import { confineCompose } from '@domains/runtime/confine.js';
import { runsTogether } from '@domains/runtime/step-order.js';
import { boxNetwork, pauseBox, removeBox, removeNetwork, resumeBox } from '@domains/runtime/box/box.js';
import { boxCompose, withReady } from '@domains/runtime/box/compose.js';
import type { BoxNetwork } from '@domains/runtime/box/proxy.js';
import { openBox, prepareBox } from '@domains/runtime/box/stack.js';
import { baseCopy, dataName, emptyData, servicesOf } from './base-copy.js';
import { removeImages } from './images.js';
import { appEnv, appProjectName, onlyServices, quickHealth, rewriteComposeConfig, withServiceEnv } from './env.js';
import { APP_STATE_DIR, composeArgs, outsideStateDir, readState, stateDirOf, writeState } from './state.js';
import { appSnapshot } from './snapshot.js';
import { reservePorts, runStep, stepLabel, waitForUrl, type StepRun } from './steps.js';
import { timeStep, timeSteps } from './timings.js';
import { filledByRonin, hasVars, markerEnv, passVars, type AppVars } from './vars.js';

// The app's compose files as the one file ronin runs (rewriteComposeConfig),
// in its state directory, with the variables by name. Env files stay as
// paths (--no-env-resolution), for confineCompose to see where they point;
// `up` reads them. Leaves in `ctx` the ports it gave.
async function writeCompose(
  dir: string,
  app: AppDefinition,
  state: AppState,
  names: string[],
  ctx: TemplateContext,
  options: AppUpOptions = {},
): Promise<BoxNetwork['services']> {
  const args = ['compose', ...app.compose!.files.flatMap((f) => ['-f', f]), 'config', '--format', 'json', '--no-env-resolution'];
  const { stdout } = await host().exec('docker', args, { cwd: dir, env: appEnv(markerEnv(names)), maxBuffer: 16 * 1024 * 1024 });
  const resolved = onlyServices(passVars(JSON.parse(stdout), names), app.compose!.services);
  if (state.as) confineCompose(resolved, dir);
  // Docker takes it from version 25: ronin's own is, another may not be.
  const asked = app.box ? withReady(resolved, app.compose!.ready ?? {}) : resolved;
  const quick = process.env.DOCKER_HOST ? quickHealth(asked) : asked;
  const boxed = app.box ? boxCompose(quick, boxNetwork(state.project)) : null;
  const { config, ports } = boxed ? { ...boxed, ports: {} } : await rewriteComposeConfig(quick, getFreePort, ctx.ports);
  ctx.ports = ports;
  const env = await serviceEnv(app, names, ctx, options);

  state.composeFile = join(await stateDirOf(dir), 'compose.json');
  if (names.length) state.vars = names;
  else delete state.vars;
  const databases = app.box ? databasesIn(config.services ?? {}) : app.seed ? dataServices(app.seed, config.services ?? {}) : [];
  const stack = withDatabaseHealth(config, databases);
  await host().fs.writeFile(state.composeFile, JSON.stringify(withServiceEnv(stack, env), null, 2));
  await writeState(dir, state);

  return boxed?.services ?? [];
}

// The manifest's `compose.env` on this app's ports. A person's variable
// (`names`) replaces a fixed value, never one ronin fills in, as in a step.
async function serviceEnv(app: AppDefinition, names: string[], ctx: TemplateContext, options: AppUpOptions) {
  const templates = composeEnvTemplates(app);
  await reservePorts(Object.values(templates).flatMap(Object.values), ctx, options);

  const mine = ([name, template]: [string, string]) => !names.includes(name) || filledByRonin(template);
  const render = ([name, template]: [string, string]) => [name, renderTemplate(template, ctx)] as const;

  return Object.fromEntries(Object.entries(templates).map(([service, env]) => [service, Object.fromEntries(Object.entries(env).filter(mine).map(render))]));
}

const namesOf = (vars: AppVars = {}) => Object.keys(vars).sort();

export interface BegunApp {
  app: AppDefinition;
  state: AppState;
  ctx: TemplateContext;
  stateDir: string;
  logFile: string;
}

// The app of `dir` with its state recorded and nothing started: what was up
// there is taken down.
export async function beginApp(dir: string, appName: string, options: AppUpOptions = {}): Promise<BegunApp> {
  const app = await loadAppDefinition(dir, appName, options.manifest);
  const stateDir = options.as ? outsideStateDir(dir) : join(dir, APP_STATE_DIR);
  await host().fs.mkdir(stateDir, { recursive: true, ...(options.as ? { mode: 0o700 } : {}) });
  // Never committed by accident: a task that runs `git add -A` in this
  // checkout must not pick up the app's logs and state. info/exclude is
  // shared by every worktree of the repo, which is what we want here. An
  // agent's checkout has neither (and ronin runs no git in it).
  if (!options.as) await excludeFromGit(dir);
  if (await readState(dir)) await appDown(dir);

  const state: AppState = {
    appName,
    project: appProjectName(appName, options.instance),
    ...(options.instance ? { instance: options.instance } : {}),
    processes: [],
    ...(options.as ? { as: options.as } : {}),
  };
  const ctx: TemplateContext = {
    ports: {},
    port: {},
    compose: '',
    dir,
    ...(options.publicHost ? { publicHost: options.publicHost } : {}),
    ...(options.publicScheme ? { publicScheme: options.publicScheme } : {}),
  };
  const logFile = join(stateDir, 'up.log');
  await host().fs.writeFile(logFile, '');
  await writeState(dir, state);

  return { app, state, ctx, stateDir, logFile };
}

// Its compose file written, and the steps that bring it up. `services`: the
// ones that hold its data, with `seed`.
export async function readyStack(dir: string, begun: BegunApp, options: AppUpOptions): Promise<{ steps: AppStep[]; services: string[] }> {
  const { app, state, ctx } = begun;
  if (app.box) {
    // Written first: what fails from here on still takes it down.
    state.box = '';
    await writeState(dir, state);
    await prepareBox(state);
  }
  const published = app.compose ? await writeCompose(dir, app, state, namesOf(options.vars), ctx, options) : [];
  ctx.compose = ['docker', ...composeArgs(state)].join(' ');
  if (app.box) {
    await openBox(dir, app, state, ctx, published, options);
    await writeState(dir, state);
  }
  const services = app.compose && hasBaseData(app) ? await servicesOf(app, state) : [];

  return { steps: upSteps(app, services), services };
}

// Brings the app up in `dir` (any checkout of the product repo). On failure it
// tears down whatever it already started before rethrowing.
export async function appUp(dir: string, appName: string, options: AppUpOptions = {}): Promise<AppSession> {
  const begun = await beginApp(dir, appName, options);
  const { app, state, ctx, stateDir, logFile } = begun;

  try {
    const { steps: order, services } = await readyStack(dir, begun, options);
    // A preview's data, from the copy of an earlier one (snapshot.ts).
    const run = options.snapshotCommit && !hasVars(options.vars) ? { appName: dataName(app, appName), dir, state, logFile, sha: options.snapshotCommit } : null;
    const snapshot = run ? appSnapshot(app, run) : null;
    // Or from the main branch's (base-copy.ts).
    const base = run && services.length ? baseCopy(app, run, services) : null;
    // The base data from scratch, once for all the commands that load it: the
    // first to fail on the copy loads them all again, up to the ones that go
    // along with it.
    let again: Promise<void> | null = null;
    const loadAgain = async (failed: AppStep, how: StepRun) => {
      const loading = order.filter(isData);
      const last = Math.max(...loading.flatMap((step, i) => (step === failed || (step.after && step.after === failed.after) ? [i] : [])));
      const data = order.find((step) => 'compose' in step && (step.services || step.ready))!;
      for (const step of [data, ...loading.slice(0, last + 1)]) await runStep(step, how);
    };
    const bring = async (step: AppStep, signal: AbortSignal): Promise<void | 'skipped'> => {
      if ((await snapshot?.before(step)) || (await base?.before(step))) return 'skipped';

      const how: StepRun = { appName, dir, state, ctx, options, logFile, signal, apart: runsTogether(order), ...(options.vars ? { vars: options.vars } : {}) };
      try {
        await runStep(step, how);
      } catch (error) {
        if (again && isData(step)) return await again;
        if (signal.aborted || !(await base?.startOver(step))) throw error;

        log.error(`aplicación ${appName}: el comando de datos base falló sobre la copia, corre desde una base vacía`, error);
        again = loadAgain(step, how);
        await again;
      }
      await snapshot?.after(step);
    };
    const loading = new Set(hasBaseData(app) ? order.filter(isData) : []);
    const steps = await timeSteps(order, order, async (step, signal) => {
      const outcome = await bring(step, signal);
      if (loading.delete(step) && !loading.size) options.onData?.({ appName, app, dir });

      return outcome;
    });

    await reservePorts([app.baseUrl], ctx, options);
    const baseUrl = renderTemplate(app.baseUrl, ctx).replace(/\/$/, '');
    await timeStep('baseUrl', () => waitForUrl(baseUrl, 120_000), steps);
    await writeState(dir, { ...state, baseUrl, ctx });
    log.info(`aplicación ${appName}: arriba en ${baseUrl}`);

    return { appName, app, dir, baseUrl, ctx, stateDir, steps, ...(base?.missing() ? { noBaseCopy: true } : {}) };
  } catch (error) {
    log.error(`aplicación ${appName}: no levantó, bajando lo que alcanzó a arrancar`, error);
    await appDown(dir);
    throw error;
  }
}

// Runs `steps` of `app` again on the app appUp left running in `dir`, after
// its checkout moved to another commit: same compose stack, same ports, same
// data (see domains/runtime/manifest.ts's stepsToRerun for which steps). Then waits for
// the app to answer again. Unlike appUp, a failure tears nothing down —
// the caller decides (a preview brings the app up from scratch instead).
// The log of this run is <stateDir>/rerun.log. With other `vars` than the
// ones it has, its compose file is written again, on the same ports.
export function appRerun(dir: string, app: AppDefinition, steps: AppStep[], vars?: AppVars): Promise<AppSession> {
  return runAgain(dir, app, liveSteps(app), steps, vars);
}

// The base data of the app up in `dir`, made again by its own code (#1586):
// from an empty base, with the rest of the app stopped meanwhile and started
// again after. Nothing of the shared copy is read or changed. If the seed
// fails, what's up again is the app on what it left.
export async function appReseed(dir: string, app: AppDefinition, vars?: AppVars): Promise<AppSession> {
  const state = await readState(dir);
  if (!hasBaseData(app) || !state?.composeFile) throw new Error(`la aplicación de ${dir} no tiene un comando de datos base`);

  const services = await servicesOf(app, state);
  await appPause(dir);
  await emptyData({ appName: state.appName, dir, state, logFile: '' }, services);
  const order = upSteps(app, services);
  const back = order.filter((step) => !('run' in step) || isData(step));
  try {
    return await runAgain(dir, app, order, back, vars);
  } catch (error) {
    await appRerun(dir, app, stepsToResume(app, []), vars).catch((e) => log.error(`aplicación ${state.appName}: no se pudo volver a arrancar`, e));
    throw error;
  }
}

async function runAgain(dir: string, app: AppDefinition, order: AppStep[], steps: AppStep[], vars?: AppVars): Promise<AppSession> {
  const state = await readState(dir);
  if (!state?.baseUrl || !state.ctx) throw new Error(`no hay una aplicación arriba en ${dir}`);
  const { ctx, baseUrl } = state;
  const logFile = join(await stateDirOf(dir), 'rerun.log');
  await host().fs.writeFile(logFile, '');
  if (state.box) await resumeBox(state);
  if (app.compose && namesOf(vars).join() !== (state.vars ?? []).join()) await writeCompose(dir, app, state, namesOf(vars), ctx);
  // The steps of the app it doesn't run again are told as skipped.
  const timings = await timeSteps(order, steps, async (step, signal) => {
    try {
      await runStep(step, { appName: state.appName, dir, state, ctx, options: {}, logFile, signal, apart: runsTogether(order), ...(vars ? { vars } : {}) });
    } catch (error) {
      throw new Error(`falló "${stepLabel(step)}": ${(error as Error).message}`);
    }
  });
  await timeStep('baseUrl', () => waitForUrl(baseUrl, 120_000), timings);
  await writeState(dir, state);
  log.info(`aplicación ${state.appName}: actualizada en ${baseUrl} (${steps.length === 0 ? 'sin pasos' : steps.map(stepLabel).join(', ')})`);
  return { appName: state.appName, app, dir, baseUrl, ctx, stateDir: await stateDirOf(dir), steps: timings };
}

// Stops the app appUp left in `dir` without losing its data (#898, part
// 4): its processes go and its compose stack stops, with its containers
// and volumes kept. appRerun with stepsToResume brings it back. Never
// throws, like appDown.
export async function appPause(dir: string): Promise<void> {
  const state = await readState(dir);
  if (!state) return;

  for (const p of state.processes) await host().stopGroup(p.pid);
  if (state.box) await pauseBox(state).catch((error) => log.error(`appPause: no se pudo detener ${state.box}`, error));
  if (state.composeFile && (await host().fs.exists(state.composeFile)))
    await host()
      .exec('docker', [...composeArgs(state), 'stop'], { cwd: dir, env: appEnv() })
      .catch((error) => log.error(`appPause: 'docker compose stop' falló para ${state.project}`, error));
  await writeState(dir, { ...state, processes: [] });
}

// What brings a paused app back on its stack (appRerun): the compose stack
// and every process, and the waits between them, in the manifest's order;
// of the rest, only `rerun` (the steps the commits since touched).
export function stepsToResume(app: AppDefinition, rerun: AppStep[]): AppStep[] {
  return liveSteps(app).filter((step) => 'compose' in step || 'start' in step || 'wait' in step || rerun.includes(step));
}

// The compose stack appUp left running in `dir`, from its state — never
// from the checkout: the arguments that follow `docker`, and its services.
// Null when the app has none. What app.exec runs in (services.ts).
export async function appCompose(dir: string): Promise<{ args: string[]; services: string[] } | null> {
  const state = await readState(dir);
  if (!state?.composeFile) return null;
  const resolved = JSON.parse(await host().fs.readFile(state.composeFile, 'utf8')) as { services?: Record<string, unknown> };
  return { args: composeArgs(state), services: Object.keys(resolved.services ?? {}) };
}

// The compose file it runs, resolved.
export const appComposeFile = async (dir: string): Promise<string | null> => (await readState(dir))?.composeFile ?? null;

// An app another process brought up with appUp and left running (the CLI's
// `app up`), or null if nothing is fully up in `dir`.
export async function attachApp(dir: string): Promise<AppSession | null> {
  const state = await readState(dir);
  if (!state?.baseUrl || !state.ctx) return null;
  const app = await loadAppDefinition(dir, state.appName);
  return { appName: state.appName, app, dir, baseUrl: state.baseUrl, ctx: state.ctx, stateDir: await stateDirOf(dir) };
}

// Stops every process appUp started and takes the compose stack down with
// its volumes. Never throws: like removeWorktree, a cleanup failure is
// logged, not allowed to mask the error that led here.
export async function appDown(dir: string): Promise<void> {
  const state = await readState(dir);
  if (!state) return;
  for (const p of state.processes) await host().stopGroup(p.pid);
  if (state.box) await removeBox(state);
  if (state.composeFile && (await host().fs.exists(state.composeFile))) {
    await host()
      .exec('docker', [...composeArgs(state), 'down', '--volumes', '--remove-orphans'], { cwd: dir, env: appEnv() })
      .catch((error) => log.error(`appDown: 'docker compose down' falló para ${state.project}`, error));
    // An instance's images (a /preview's pr-N, a prototype's) are its own and
    // go with it (#730), but for the last ones (images.ts); the app's default
    // project keeps its, for the next run to start from cache.
    if (state.instance) await removeImages(state.project).catch((error) => log.error(`appDown: no se pudieron borrar las imágenes de ${state.project}`, error));
  }
  if (state.box !== undefined) await removeNetwork(state.project);
  await host().fs.rm(join(await stateDirOf(dir), 'state.json'), { force: true });
}

async function excludeFromGit(dir: string): Promise<void> {
  try {
    const { stdout } = await host().exec('git', ['rev-parse', '--git-common-dir'], { cwd: dir });
    const commonDir = stdout.trim();
    const excludeFile = join(commonDir.startsWith('/') ? commonDir : join(dir, commonDir), 'info', 'exclude');
    const current = await host()
      .fs.readFile(excludeFile, 'utf8')
      .catch(() => '');
    if (!current.split('\n').includes(`${APP_STATE_DIR}/`)) {
      await host().fs.mkdir(join(excludeFile, '..'), { recursive: true });
      await host().fs.appendFile(excludeFile, `${current.endsWith('\n') || current === '' ? '' : '\n'}${APP_STATE_DIR}/\n`);
    }
  } catch (error) {
    log.error(`no se pudo excluir ${APP_STATE_DIR}/ de git en ${dir}`, error);
  }
}
