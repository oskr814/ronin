import type { RepoEntry } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { appNameOf, folderOf, isPage, problemsOf } from '@ui/app-file/problems.js';
import { saysNeeds, withNeeds } from '@ui/app-file/needs.js';
import { readAppFile } from '@ui/app-file/read.js';
import type { AppFile } from '@ui/app-file/types.js';
import { repoManifest } from './manifest.js';

// Which apps of a manifest come up for a change (#1586): the ones whose files
// it touches, with what they need. Only once the manifest says what they
// need: without that, one alone may come up without its API, so all do.

export interface UpApp {
  name: string;
  // Where its files are; empty, the whole repo.
  path: string;
  // Without it, it doesn't say; empty, none.
  needs?: string[];
  // Its URL is a page, not a check (`/health`).
  page: boolean;
  // The folders of the repo's packages it depends on.
  uses: string[];
}

export interface AppChoice {
  name: string;
  needs?: string[];
  // Marked from the start, and why.
  on?: true;
  why?: string;
}

interface Package {
  dir: string;
  name: string;
  deps: string[];
}

const MAX_BUFFER = 32 * 1024 * 1024;

// Every package.json at `ref`, in one read. A repo without them has none.
async function packagesAt(repo: string, ref: string): Promise<Package[]> {
  const found = await host()
    .exec('git', ['grep', '-I', '-z', '--no-color', '-e', '', ref, '--', 'package.json', '*/package.json'], { cwd: repo, maxBuffer: MAX_BUFFER })
    .then(
      ({ stdout }) => stdout,
      () => '',
    );
  const texts = new Map<string, string[]>();
  for (const line of found.split('\n')) {
    const cut = line.indexOf('\0');
    if (cut < 0) continue;

    const file = line.slice(ref.length + 1, cut);
    texts.set(file, [...(texts.get(file) ?? []), line.slice(cut + 1)]);
  }

  return [...texts].flatMap(([file, lines]) => {
    try {
      const { name, dependencies, devDependencies } = JSON.parse(lines.join('\n')) as Record<string, unknown>;
      if (typeof name !== 'string') return [];

      return [{ dir: file.replace(/\/?package\.json$/, ''), name, deps: Object.keys({ ...(dependencies ?? {}), ...(devDependencies ?? {}) }) }];
    } catch {
      return [];
    }
  });
}

// The folders of the repo's packages the one in `dir` depends on, and theirs.
export function foldersUsed(dir: string, packages: Package[]): string[] {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const seen = new Set<Package>();
  const add = (from: Package | undefined) =>
    from?.deps.forEach((dep) => {
      const used = byName.get(dep);
      if (!used || seen.has(used)) return;

      seen.add(used);
      add(used);
    });
  add(packages.find((p) => p.dir === dir));

  return [...seen].map((p) => p.dir).filter((folder) => folder && folder !== dir);
}

// The apps of a manifest, with the packages each uses as they are at `ref`.
export async function upAppsOf(file: AppFile, repo: string, ref: string): Promise<UpApp[]> {
  const packages = saysNeeds(file.apps) ? await packagesAt(repo, ref) : [];

  return file.apps.map((app) => {
    const path = folderOf(app);

    return { name: appNameOf(app), path, ...(app.needs ? { needs: app.needs } : {}), page: isPage(app), uses: path ? foldersUsed(path, packages) : [] };
  });
}

// The ones of the repo's manifest, on the branch ronin works from; none when it can't be read.
export async function repoUpApps(entry: RepoEntry): Promise<UpApp[]> {
  const raw = (await repoManifest(entry))?.raw;
  const file = raw === undefined ? undefined : readAppFile(raw).file;
  if (!file || Object.keys(problemsOf(file, null)).length) return [];

  return upAppsOf(file, entry.productRepoPath, entry.worktreeBaseRef ?? config.worktreeBaseRef);
}

function whyTouched(app: UpApp, changed: string[]): string | undefined {
  const under = (folder: string) => changed.some((file) => file.startsWith(`${folder}/`));
  if (app.path ? under(app.path) : changed.length > 0) return 'la cambia el pull request';

  const used = app.uses.find(under);

  return used && `usa ${used}, que cambia`;
}

// The ones to bring up for `changed`, without what they need. An API nobody
// opens by itself brings the pages that use it; a change that is none's
// (docs, CI), the first page.
export function appsFor(apps: UpApp[], changed: string[]): AppChoice[] {
  if (!saysNeeds(apps)) return apps.map(({ name }) => ({ name, on: true }));

  const why = new Map<string, string>();
  for (const app of apps) {
    const reason = whyTouched(app, changed);
    if (reason) why.set(app.name, reason);
  }

  const opened = withNeeds(
    apps,
    apps.filter((app) => app.page && why.has(app.name)).map((app) => app.name),
  );
  const alone = apps.filter((app) => !app.page && why.has(app.name) && !opened.includes(app.name));
  for (const page of apps.filter((app) => app.page && !why.has(app.name))) {
    const used = alone.find((app) => withNeeds(apps, [page.name]).includes(app.name));
    if (used) why.set(page.name, `usa ${used.name}, que cambia`);
  }

  const first = apps.find((app) => app.page) ?? apps[0];
  if (!why.size && first) why.set(first.name, 'la primera: el pull request no cambia ninguna');

  return apps.map(({ name, needs }) => ({
    name,
    ...(needs?.length ? { needs } : {}),
    ...(why.has(name) ? { on: true as const, why: why.get(name)! } : {}),
  }));
}

// The manifest with only those apps and what they need, which then all come
// up together. The same text when it's what it already says.
export function manifestWith(raw: string, chosen: string[] | undefined): string {
  const { file } = readAppFile(raw);
  if (!file || !chosen) return raw;

  const named = file.apps.map((app) => ({ name: appNameOf(app), needs: app.needs }));
  const up = withNeeds(named, chosen);
  if (up.length === file.apps.length && !saysNeeds(file.apps)) return raw;

  const apps = file.apps.filter((app) => up.includes(appNameOf(app))).map(({ needs: _, ...app }) => app);

  return JSON.stringify({ ...file, apps });
}
