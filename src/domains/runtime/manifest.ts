import { join, matchesGlob } from 'node:path';
import { host } from '@platform/host/host.js';
import { config } from '@platform/config/config.js';
import { currentRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { parseAgentBlock } from '@platform/agents/agent-setup/manifest.js';
import { appNameOf, folderOf } from '@ui/app-file/problems.js';
import { isOldFormat, readAppFile } from '@ui/app-file/read.js';
import { definitionsOf, SHARED_DATA } from './box/definition.js';
import type { AppDefinition, AppStep } from './types.js';

// The app manifest: how to bring a product repo's apps up in a worktree so
// ronin can use them — see docs/DESIGN.md §11.2. A person writes it (#1586):
// as a ronin.app.json at the root of the repo or, without one, in Ajustes,
// which keeps it in the repo's `appManifest` (#925), the same for every
// branch. The two are never mixed. Whatever its source, its commands never
// come from a checkout an agent can write for something ronin runs as
// itself (§7.3, confine.ts).
export const APP_MANIFEST_FILE = 'ronin.app.json';

export { publicUrl, renderTemplate } from './templates.js';

// What someone who asks for an app reads when nothing says how it comes up.
export const NO_MANIFEST = 'No hay un manifiesto de aplicaciones para este repositorio: hay que escribirlo en Ajustes, en el repositorio.';
export const OLD_MANIFEST = 'El manifiesto tiene el formato anterior, que ya no se usa: hay que escribirlo otra vez en Ajustes, en el repositorio.';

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

// Whether it says how the apps come up: one of the format before doesn't
// count, nor one that only has `agent` (#1044). One that can't be read does,
// for its error to be seen.
export const bringsApps = (raw: string): boolean => !isOldFormat(raw) && readAppFile(raw).file?.apps.length !== 0;

// The repo's own file (#1586) or, without one, ronin's. One that doesn't
// count is given only when it's all there is, for whoever parses it to say so.
function whichOf(own: string | null, stored: ManifestText | null): ManifestText | null {
  if (own !== null && bringsApps(own)) return { raw: own, from: 'repo' };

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

interface AppManifest {
  apps: Record<string, AppDefinition>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseAppManifest(raw: string): AppManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${APP_MANIFEST_FILE} no es JSON válido: ${(error as Error).message}`);
  }
  if (!isObject(parsed)) throw new Error(`${APP_MANIFEST_FILE} debe ser un objeto`);
  if (isOldFormat(raw)) throw new Error(OLD_MANIFEST);

  // `agent` (#1044): how to prepare the repo for the agent's runs, which
  // platform/agents/agent-setup reads. A repo may have it and no app.
  const agent = parseAgentBlock(parsed.agent, `${APP_MANIFEST_FILE}.agent`);
  if (agent?.setup !== undefined && parsed.apps === undefined) return { apps: {} };

  const { file, error } = readAppFile(raw);
  if (!file) throw new Error(`${APP_MANIFEST_FILE}: ${error}`);

  return { apps: definitionsOf(file) };
}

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

// Which steps a running app has to go through again after its checkout
// moved and `changedFiles` (repo paths) changed: those whose `rerunOn`
// matches one of them, in order. None means nothing has to run: the dev
// servers reload the rest.
export function stepsToRerun(app: Pick<AppDefinition, 'steps'>, changedFiles: string[]): AppStep[] {
  return app.steps.filter((step) => step.rerunOn?.some((glob) => changedFiles.some((file) => matchesGlob(file, glob))));
}

// `manifest`: the manifest's text, when the caller read it from somewhere
// other than the checkout (a preview, from the PR's base — see preview.ts).
export async function loadAppDefinition(checkoutDir: string, appName: string, manifest?: string): Promise<AppDefinition> {
  const raw = manifest ?? (await manifestIn(checkoutDir))?.raw;
  if (raw === undefined) throw new Error(NO_MANIFEST);

  const { apps } = parseAppManifest(raw);
  // The shared data are of all of them: any says how they're made.
  const app = apps[appName] ?? (appName === SHARED_DATA ? Object.values(apps)[0] : undefined);
  if (!app) throw new Error(`${APP_MANIFEST_FILE} no define la aplicación "${appName}"`);

  return app;
}

// The repo's own ronin.app.json: the one on the base branch ronin works
// from (the checkout can be on any branch), or the checkout's if git can't
// say. Null if the repo has none.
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

// The apps of a manifest's text, each with its folder, read loosely (the
// names in one of the format before are still the repo's apps): none when it
// can't be read.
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
