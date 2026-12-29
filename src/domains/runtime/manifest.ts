import { join, matchesGlob } from 'node:path';
import { host } from '@platform/host/host.js';
import { config } from '@platform/config/config.js';
import { currentRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { parseAgentBlock } from '@platform/agents/agent-setup/manifest.js';
import { liveSteps, SEED_STEP, upSteps } from './seed-steps.js';
import { appNameOf, folderOf } from '@ui/app-file/problems.js';
import { isOldFormat, readAppFile } from '@ui/app-file/read.js';
import { definitionsOf, SHARED_DATA } from './box/definition.js';
import { checkOrder } from './step-order.js';
import type { AppDefinition, AppSeed, AppSnapshot, AppStep, LoginStep, Viewport } from './types.js';

// The app manifest: how to bring each of a product repo's apps up in a
// worktree so ronin can use it — see docs/DESIGN.md §11.2. ronin keeps it
// (#925, the repo's `appManifest`): it matters to ronin, not to the repo's
// team, so ronin's agent writes it and repairs it when a preview fails to
// come up (previews/preview/repair.ts), and a person can still edit it in
// Ajustes. The same for every branch.
//
// A ronin.app.json at the root of the repo is only where it starts from:
// used while ronin has none, and taken in as ronin's own the first time a
// preview reads it from the base branch. Once ronin has one, the repo's
// file isn't read. The two are never mixed. Whatever its source, its
// commands run on this host, so it is never read from a checkout an agent
// can write for something ronin runs as itself (§7.3, confine.ts).
export const APP_MANIFEST_FILE = 'ronin.app.json';

export { composeEnvTemplates, namedPortsIn, publicizeTemplate, publicPortsIn, publicUrl, renderTemplate, usesCompose } from './templates.js';

const MANIFEST_MAX_BUFFER = 10 * 1024 * 1024;

// A manifest's text and where it came from: the repo's file, or ronin's.
export interface ManifestText {
  raw: string;
  from: 'repo' | 'ronin';
}

// The one ronin keeps for the repo (#925): the entry's, or the active repo's.
export function storedManifest(entry?: RepoEntry | null): ManifestText | null {
  const text = (entry === undefined ? currentRepo() : entry)?.appManifest?.text;

  return text ? { raw: text, from: 'ronin' } : null;
}

// The repo's own file (#1586) or, without one, ronin's. A file of the format
// before this one only counts while ronin has none.
function whichOf(own: string | null, stored: ManifestText | null): ManifestText | null {
  if (own !== null && !isOldFormat(own)) return { raw: own, from: 'repo' };

  return stored ?? (own !== null ? { raw: own, from: 'repo' } : null);
}

// The one at `ref`, from the repo's shared checkout by commit (never the
// agent's), or ronin's.
export async function manifestAt(ref: string, given?: RepoEntry | null): Promise<ManifestText | null> {
  const entry = given === undefined ? currentRepo() : given;
  if (!entry) return null;

  const raw = await host()
    .exec('git', ['show', `${ref}:${APP_MANIFEST_FILE}`], { cwd: entry.productRepoPath, maxBuffer: MANIFEST_MAX_BUFFER })
    .then(
      ({ stdout }) => stdout,
      () => null,
    );

  return whichOf(raw, storedManifest(entry));
}

// The one in a checkout (a worktree, the root's clone), or ronin's.
export async function manifestIn(dir: string, entry?: RepoEntry | null): Promise<ManifestText | null> {
  const raw = await host()
    .fs.readFile(join(dir, APP_MANIFEST_FILE), 'utf8')
    .catch(() => null);

  return whichOf(raw, storedManifest(entry));
}

export interface AppManifest {
  apps: Record<string, AppDefinition>;
}

export const DEFAULT_VIEWPORTS: AppDefinition['viewports'] = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844, isMobile: true },
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${where} falta o no es un string`);
  return value;
}

function optStr(value: unknown, where: string): string | undefined {
  return value === undefined ? undefined : str(value, where);
}

function optNumber(value: unknown, where: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !(value > 0)) throw new Error(`${where} debe ser un número positivo`);
  return value;
}

function optEnv(value: unknown, where: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value) || Object.values(value).some((v) => typeof v !== 'string')) {
    throw new Error(`${where} debe ser un objeto de strings`);
  }
  return value as Record<string, string>;
}

function optGlobs(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${where} debe ser una lista no vacía de globs`);
  return value.map((g, i) => str(g, `${where}[${i}]`));
}

// `rerunOn` and `after`, only set when the manifest has them, so a step
// without them compares equal to one written before they existed.
function withOrder<T extends AppStep>(step: T, raw: Record<string, unknown>, where: string): T {
  const rerunOn = optGlobs(raw.rerunOn, `${where}.rerunOn`);
  // An empty `after` waits for nothing.
  if (raw.after !== undefined && !Array.isArray(raw.after)) throw new Error(`${where}.after debe ser una lista de nombres de pasos`);
  const after = raw.after?.map((name: unknown, i: number) => str(name, `${where}.after[${i}]`));

  return { ...step, ...(rerunOn ? { rerunOn } : {}), ...(after ? { after } : {}) };
}

function parseStep(raw: unknown, where: string): AppStep {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  if ('compose' in raw) {
    if (raw.compose !== 'up') throw new Error(`${where}.compose solo admite "up"`);
    return withOrder({ compose: 'up' }, raw, where);
  }
  if ('run' in raw) {
    return withOrder(
      {
        run: str(raw.run, `${where}.run`),
        name: optStr(raw.name, `${where}.name`),
        cwd: optStr(raw.cwd, `${where}.cwd`),
        env: optEnv(raw.env, `${where}.env`),
        timeoutSeconds: optNumber(raw.timeoutSeconds, `${where}.timeoutSeconds`),
      },
      raw,
      where,
    );
  }
  if ('start' in raw) {
    return withOrder(
      {
        start: str(raw.start, `${where}.start`),
        name: str(raw.name, `${where}.name`),
        cwd: optStr(raw.cwd, `${where}.cwd`),
        env: optEnv(raw.env, `${where}.env`),
      },
      raw,
      where,
    );
  }
  if ('wait' in raw) {
    return withOrder(
      {
        wait: str(raw.wait, `${where}.wait`),
        name: optStr(raw.name, `${where}.name`),
        timeoutSeconds: optNumber(raw.timeoutSeconds, `${where}.timeoutSeconds`),
      },
      raw,
      where,
    );
  }
  throw new Error(`${where} no es un paso conocido (compose, run, start o wait)`);
}

// A step's `name`, which `snapshot.after` refers to.
export function stepName(step: AppStep): string | undefined {
  return 'compose' in step ? undefined : step.name;
}

// A compose service's name, as `docker compose` accepts it: nothing a
// shell would read.
const SERVICE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

function parseServices(raw: unknown, where: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error(`${where} debe ser una lista no vacía`);
  const services = raw.map((s, i) => str(s, `${where}[${i}]`));
  const bad = services.find((s) => !SERVICE_RE.test(s));
  if (bad) throw new Error(`${where}: "${bad}" no es un nombre de servicio de compose`);

  return services;
}

function parseSnapshot(raw: unknown, steps: AppStep[], where: string): AppSnapshot {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);

  const after = str(raw.after, `${where}.after`);
  const services = parseServices(raw.services, `${where}.services`);

  const compose = steps.findIndex((s) => 'compose' in s);
  const index = steps.findIndex((s) => stepName(s) === after);
  if (index < 0) throw new Error(`${where}.after: no hay un paso con name "${after}"`);
  if (compose < 0 || index < compose) throw new Error(`${where}.after: el paso "${after}" tiene que ir después del paso "compose"`);

  return { after, services };
}

function parseSeed(raw: unknown, steps: AppStep[], where: string): AppSeed {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);

  const services = raw.services === undefined ? undefined : parseServices(raw.services, `${where}.services`);
  const step = parseStep({ ...raw, run: str(raw.run, `${where}.run`), name: SEED_STEP }, where) as AppSeed;
  if (!steps.some((s) => 'compose' in s)) throw new Error(`${where}: la aplicación necesita un paso "compose" con la base de datos`);
  if (steps.some((s) => stepName(s) === SEED_STEP)) throw new Error(`${where}: ya hay un paso con name "${SEED_STEP}": lo reemplaza este comando`);

  return { ...step, ...(services ? { services } : {}) };
}

function parseLoginStep(raw: unknown, where: string): LoginStep {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  if ('goto' in raw) return { goto: str(raw.goto, `${where}.goto`) };
  if ('click' in raw) return { click: str(raw.click, `${where}.click`) };
  if ('fill' in raw) return { fill: str(raw.fill, `${where}.fill`), value: str(raw.value, `${where}.value`) };
  if ('waitForUrl' in raw) return { waitForUrl: str(raw.waitForUrl, `${where}.waitForUrl`) };
  if ('waitFor' in raw) return { waitFor: str(raw.waitFor, `${where}.waitFor`) };
  throw new Error(`${where} no es un paso de login conocido (goto, click, fill, waitForUrl o waitFor)`);
}

function parseViewport(raw: unknown, fallback: Viewport, where: string): Viewport {
  if (raw === undefined) return fallback;
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  return {
    width: optNumber(raw.width, `${where}.width`) ?? fallback.width,
    height: optNumber(raw.height, `${where}.height`) ?? fallback.height,
    isMobile: typeof raw.isMobile === 'boolean' ? raw.isMobile : fallback.isMobile,
  };
}

function parseComposeEnv(raw: unknown, where: string): Record<string, Record<string, string>> | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);

  return Object.fromEntries(
    Object.entries(raw).map(([service, env]) => {
      if (!SERVICE_RE.test(service)) throw new Error(`${where}: "${service}" no es un nombre de servicio de compose`);

      return [service, optEnv(env, `${where}.${service}`) ?? {}];
    }),
  );
}

function parseApp(raw: unknown, where: string): AppDefinition {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  let compose: AppDefinition['compose'];
  if (raw.compose !== undefined) {
    if (!isObject(raw.compose) || !Array.isArray(raw.compose.files) || raw.compose.files.length === 0) {
      throw new Error(`${where}.compose.files debe ser una lista no vacía`);
    }
    const env = parseComposeEnv(raw.compose.env, `${where}.compose.env`);
    const services = raw.compose.services === undefined ? undefined : parseServices(raw.compose.services, `${where}.compose.services`);
    compose = { files: raw.compose.files.map((f, i) => str(f, `${where}.compose.files[${i}]`)), ...(services ? { services } : {}), ...(env ? { env } : {}) };
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw new Error(`${where}.steps debe ser una lista no vacía`);
  const steps = raw.steps.map((s, i) => parseStep(s, `${where}.steps[${i}]`));
  if (steps.some((s) => 'compose' in s) && !compose) throw new Error(`${where}: hay un paso "compose" pero falta compose.files`);
  const starts = steps.flatMap((s) => ('start' in s ? [s.name] : []));
  if (new Set(starts).size !== starts.length) throw new Error(`${where}: dos pasos "start" con el mismo name`);

  if (!Array.isArray(raw.users) || raw.users.length === 0) throw new Error(`${where}.users debe ser una lista no vacía`);
  const users = raw.users.map((u, i) => {
    if (!isObject(u)) throw new Error(`${where}.users[${i}] no es un objeto`);
    return {
      role: str(u.role, `${where}.users[${i}].role`),
      username: str(u.username, `${where}.users[${i}].username`),
      password: str(u.password, `${where}.users[${i}].password`),
      notes: optStr(u.notes, `${where}.users[${i}].notes`),
    };
  });
  if (!Array.isArray(raw.login) || raw.login.length === 0) throw new Error(`${where}.login debe ser una lista no vacía`);

  let seedPaths: string[] | undefined;
  if (raw.seedPaths !== undefined) {
    if (!Array.isArray(raw.seedPaths) || raw.seedPaths.length === 0) throw new Error(`${where}.seedPaths debe ser una lista no vacía`);
    seedPaths = raw.seedPaths.map((p, i) => str(p, `${where}.seedPaths[${i}]`));
  }

  const snapshot = raw.snapshot === undefined ? undefined : parseSnapshot(raw.snapshot, steps, `${where}.snapshot`);
  const seed = raw.seed === undefined ? undefined : parseSeed(raw.seed, steps, `${where}.seed`);
  if (seed && snapshot) throw new Error(`${where}: "seed" y "snapshot" no van juntos: con "seed" la copia de los datos ya sale sola`);
  checkOrder(upSteps({ steps, ...(seed ? { seed } : {}) }, []), snapshot, where);

  const viewports = isObject(raw.viewports) ? raw.viewports : {};
  return {
    path: str(raw.path, `${where}.path`),
    compose,
    steps,
    baseUrl: str(raw.baseUrl, `${where}.baseUrl`),
    homePath: optStr(raw.homePath, `${where}.homePath`),
    users,
    login: raw.login.map((s, i) => parseLoginStep(s, `${where}.login[${i}]`)),
    viewports: {
      desktop: parseViewport(viewports.desktop, DEFAULT_VIEWPORTS.desktop, `${where}.viewports.desktop`),
      mobile: parseViewport(viewports.mobile, DEFAULT_VIEWPORTS.mobile, `${where}.viewports.mobile`),
    },
    ...(seedPaths ? { seedPaths } : {}),
    ...(snapshot ? { snapshot } : {}),
    ...(seed ? { seed } : {}),
  };
}

export function parseAppManifest(raw: string): AppManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${APP_MANIFEST_FILE} no es JSON válido: ${(error as Error).message}`);
  }
  if (!isObject(parsed)) throw new Error(`${APP_MANIFEST_FILE} debe ser un objeto`);
  if (!isOldFormat(raw) && parsed.apps !== undefined) {
    const { file, error } = readAppFile(raw);
    if (!file) throw new Error(`${APP_MANIFEST_FILE}: ${error}`);

    return { apps: definitionsOf(file) };
  }
  // `agent` (#1044): how to prepare the repo for the agent's runs, which
  // platform/agents/agent-setup reads. A repo may have it and no app.
  const agent = parseAgentBlock(parsed.agent, `${APP_MANIFEST_FILE}.agent`);
  const onlyAgent = agent?.setup !== undefined && parsed.apps === undefined;
  if (!onlyAgent && (!isObject(parsed.apps) || Object.keys(parsed.apps).length === 0)) {
    throw new Error(`${APP_MANIFEST_FILE} debe tener \`apps\` con al menos una aplicación`);
  }
  const apps: Record<string, AppDefinition> = {};
  for (const [name, app] of Object.entries(isObject(parsed.apps) ? parsed.apps : {})) apps[name] = parseApp(app, `${APP_MANIFEST_FILE}.apps.${name}`);
  return { apps };
}

// Which steps a running app has to go through again after its checkout
// moved and `changedFiles` (repo paths) changed: those whose `rerunOn`
// matches one of them, in the manifest's order. Null when no step of the
// app declares `rerunOn` at all — a manifest that hasn't adopted it can't
// say what's safe to skip, so the caller brings the app up from scratch.
// An empty list means nothing has to run: the dev servers reload the rest.
// The apps whose folder has a file the PR changes. An app at the repo's root
// would have them all, so it doesn't count.
export function appsTouched(apps: Record<string, { path: string }>, changed: string[]): string[] {
  return Object.entries(apps)
    .filter(([, app]) => {
      const folder = app.path.replace(/^\.\/?/, '').replace(/\/+$/, '');
      return folder !== '' && changed.some((file) => file.startsWith(`${folder}/`));
    })
    .map(([name]) => name);
}

export function stepsToRerun(app: Pick<AppDefinition, 'steps' | 'seed'>, changedFiles: string[]): AppStep[] | null {
  const steps = liveSteps(app);
  if (!steps.some((step) => step.rerunOn)) return null;

  return steps.filter((step) => step.rerunOn?.some((glob) => changedFiles.some((file) => matchesGlob(file, glob))));
}

// `manifest`: the manifest's text, when the caller read it from somewhere
// other than the checkout (a preview, from the PR's base — see preview.ts).
export async function loadAppDefinition(checkoutDir: string, appName: string, manifest?: string): Promise<AppDefinition> {
  const raw = manifest ?? (await manifestIn(checkoutDir))?.raw;
  if (raw === undefined)
    throw new Error(
      `ronin no guarda un manifiesto de aplicaciones para este repositorio, ni hay un ${APP_MANIFEST_FILE} en ${checkoutDir} — ver docs/DESIGN.md §11.2`,
    );

  const { apps } = parseAppManifest(raw);
  // The shared data are of all of them: any says how they're made.
  const app = apps[appName] ?? (appName === SHARED_DATA ? Object.values(apps).find((a) => a.box) : undefined);
  if (!app) throw new Error(`${APP_MANIFEST_FILE} no define la aplicación "${appName}"`);

  return app;
}

// The repo's own ronin.app.json: the one on the base branch ronin works
// from (the checkout can be on any branch), or the checkout's if git can't
// say. Null if the repo has none. Only a starting point: ronin's wins.
export async function repoOwnManifest(entry: RepoEntry): Promise<string | null> {
  const base = entry.worktreeBaseRef ?? config.worktreeBaseRef;

  return host()
    .exec('git', ['show', `${base}:${APP_MANIFEST_FILE}`], { cwd: entry.productRepoPath, maxBuffer: MANIFEST_MAX_BUFFER })
    .then(
      ({ stdout }) => stdout,
      () => host().fs.readFile(join(entry.productRepoPath, APP_MANIFEST_FILE), 'utf8'),
    )
    .catch(() => null);
}

// The manifest the repo's apps come from.
export async function repoManifest(entry: RepoEntry): Promise<ManifestText | null> {
  return whichOf(await repoOwnManifest(entry), storedManifest(entry));
}

// The apps of a manifest's text, each with its folder, read loosely: none
// when it can't be read.
export function appPathsIn(raw: string | undefined): Record<string, string> {
  if (raw === undefined) return {};

  const { file } = readAppFile(raw);
  if (file) return Object.fromEntries(file.apps.map((app) => [appNameOf(app), folderOf(app)]));

  try {
    const { apps } = JSON.parse(raw) as { apps?: Record<string, { path?: unknown }> };

    return Object.fromEntries(Object.entries(apps ?? {}).flatMap(([name, app]) => (typeof app?.path === 'string' ? [[name, app.path]] : [])));
  } catch {
    return {};
  }
}

// The apps of the repo's manifest, each with its folder.
export const repoAppPaths = async (entry: RepoEntry): Promise<Record<string, string>> => appPathsIn((await repoManifest(entry))?.raw);

// Their names, for /spike, /spec, /prototype and /preview.
export async function repoApps(entry: RepoEntry): Promise<string[]> {
  return Object.keys(await repoAppPaths(entry));
}
