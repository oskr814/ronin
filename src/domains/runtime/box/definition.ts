import { matchesGlob } from 'node:path';
import { withNeeds } from '@ui/app-file/needs.js';
import { stagesOf } from '@ui/app-file/commands.js';
import { appNameOf, folderOf, isPage, portOf, problemsOf } from '@ui/app-file/problems.js';
import { STANDARD_FILES } from '@ui/app-file/compose.js';
import type { AppEntry, AppFile, Command } from '@ui/app-file/types.js';
import type { AppDefinition, AppStep } from '../types.js';

// The app file a person writes (#1586, part 5), as the steps ronin runs: the
// services and what to install at once, then the commands in their order, and
// the apps all together at the end. Each app's definition is for it to come
// up with the ones it needs; in a file that says what none needs, with all.

// The shared copy of the base data: the repo's, not one app's.
export const SHARED_DATA = 'datos-base';

// What a new commit has to change for each part to run again. The person
// says nothing about it in the file: installing goes with the dependencies,
// loading data with the seeds and migrations, and any other command (a
// build) may depend on anything.
const DEPENDENCIES = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'uv.lock',
  'pyproject.toml',
  'poetry.lock',
  'Pipfile.lock',
  'requirements*.txt',
  'Gemfile.lock',
  'composer.lock',
  'go.sum',
  'Cargo.lock',
  '*.csproj',
].flatMap((name) => [name, `**/${name}`]);
const DATA = ['seed', 'seeds', 'migration', 'migrations', 'dumps', 'fixtures']
  .flatMap((folder) => [`${folder}/**`, `**/${folder}/**`])
  .concat('**/*seed*', '*seed*');
const ANYTHING = ['**'];

// `**` doesn't go into a folder whose name starts with a dot, which holds
// no code of an app.
export const touches = (globs: string[], files: string[]) => globs.some((glob) => files.some((file) => matchesGlob(file, glob)));

const pathOf = (app: AppEntry) => new URL(app.url).pathname;

// The page that opens: what the person asked for, the only app the pull
// request touches, or the first whose URL is a page and not a check
// (`/health`).
export function mainApp(file: AppFile, touched: string[] = []): string {
  const pages = file.apps.filter(isPage);
  const changed = pages.filter((app) => touched.includes(appNameOf(app)));

  return appNameOf(changed.length === 1 ? changed[0]! : (pages[0] ?? file.apps[0]!));
}

// Names nobody else has, for the steps to wait for each other.
function namer(taken: string[]): (name: string) => string {
  const used = new Set(taken);

  return (name) => {
    let own = name;
    for (let n = 2; used.has(own); n++) own = `${name} (${n})`;
    used.add(own);

    return own;
  };
}

export function definitionsOf(file: AppFile): Record<string, AppDefinition> {
  const [problem] = Object.values(problemsOf(file, null));
  if (problem) throw new Error(problem);
  if (!file.apps.some((app) => app.needs?.length)) return together(file);

  const named = file.apps.map((app) => ({ name: appNameOf(app), needs: app.needs }));

  return Object.fromEntries(
    named.map(({ name }) => {
      const up = withNeeds(named, [name]);

      return [name, together({ ...file, apps: file.apps.filter((app) => up.includes(appNameOf(app))) })[name]!];
    }),
  );
}

// The apps of the file, all of them up at once.
function together(file: AppFile): Record<string, AppDefinition> {
  const named = namer(['compose', ...file.apps.map(appNameOf)]);
  const steps: AppStep[] = [];
  const add = (commands: Command[] | undefined, first: string[], how: (command: Command) => { rerunOn: string[]; data?: true }) => {
    let waits = first;
    for (const stage of stagesOf(commands)) {
      const mine = stage.map((command): Extract<AppStep, { run: string }> => {
        return { run: command.run, name: named(command.run), after: waits, timeoutSeconds: 20 * 60, ...how(command) };
      });
      steps.push(...mine);
      waits = mine.map((step) => step.name!);
    }

    return waits;
  };

  const compose = file.compose ? ['compose'] : [];
  if (file.compose) steps.push({ compose: 'up', after: [] });
  const installed = add(file.install, [], () => ({ rerunOn: DEPENDENCIES }));
  const loaded = add(file.commands, [...compose, ...installed], ({ data }) => (data ? { data: true, rerunOn: DATA } : { rerunOn: ANYTHING }));
  for (const app of file.apps) steps.push({ start: app.run, name: appNameOf(app), after: loaded, rerunOn: DEPENDENCIES });
  for (const app of file.apps) {
    const answers = `http://127.0.0.1:{{port.${portOf(app)}}}${pathOf(app)}`;
    steps.push({ wait: answers, name: named(`${appNameOf(app)} responde`), timeoutSeconds: 300, after: [appNameOf(app)], rerunOn: DEPENDENCIES });
  }

  const shared = {
    ...(file.compose
      ? {
          compose: {
            files: file.compose.file ? [file.compose.file] : [],
            ...(file.compose.services ? { services: file.compose.services.map((s) => s.name) } : {}),
            ready: Object.fromEntries((file.compose.services ?? []).flatMap((s) => (s.ready?.trim() ? [[s.name, s.ready]] : []))),
          },
        }
      : {}),
    steps,
    viewports: { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844, isMobile: true } },
    box: { ports: file.apps.map((app) => portOf(app)!) },
  };

  return Object.fromEntries(
    file.apps.map((app) => [appNameOf(app), { ...shared, path: folderOf(app) || '.', baseUrl: `http://127.0.0.1:{{port.${portOf(app)}}}` }]),
  );
}

// The compose files whose change needs the app up from scratch: with none
// named, any Docker would find by itself.
export const composeNames = (app: Pick<AppDefinition, 'compose'>): string[] => (app.compose?.files.length === 0 ? STANDARD_FILES : (app.compose?.files ?? []));
