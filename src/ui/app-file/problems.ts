import { composeFileOf } from './compose.js';
import { listed } from './commands.js';
import type { AppEntry, AppFile, Command, ComposeFiles } from './types.js';

const LOCAL_URL = /^http:\/\/localhost(?::(\d+))?(?:\/|$)/;

// What an app is called: its alias or, without one, its command, without the
// `cd` it starts with.
export function appNameOf(app: AppEntry): string {
  return app.alias?.trim() || app.run?.trim().replace(/^cd\s+\S+\s*&&\s*/, '') || '';
}

// Where its files are, as it says; empty, the whole repo.
export const folderOf = (app: AppEntry): string =>
  app.path
    ?.trim()
    .replace(/^(\.?\/+|\.$)/, '')
    .replace(/\/+$/, '') ?? '';

// The folder its command goes into, to fill in where its files are.
export const cdOf = (app: AppEntry): string => /^cd\s+(?:\.\/)?(\S+?)\/*\s*&&/.exec(app.run?.trim() ?? '')?.[1] ?? '';

// Whether its URL is a page to open, and not a check (`/health`).
export const isPage = (app: AppEntry): boolean => new URL(app.url).pathname === '/';

// The port its URL is on; null if it isn't one of localhost.
export function portOf(app: AppEntry): number | null {
  const local = LOCAL_URL.exec(app.url ?? '');
  if (!local) return null;

  const port = Number(local[1] ?? 80);

  return port >= 1 && port <= 65535 ? port : null;
}

function urlProblem(app: AppEntry): string | null {
  if (!app.url?.trim()) return 'Falta la URL.';
  if (!LOCAL_URL.test(app.url)) return 'Tiene que empezar con http://localhost.';
  if (portOf(app) === null) return 'Ese puerto no existe.';

  return null;
}

type Problems = Record<string, string>;

function commandProblems(commands: Command[] | undefined, key: string, out: Problems): void {
  const closed = new Set<string>();
  listed(commands).forEach((command, i, list) => {
    const before = list[i - 1]?.group;
    if (before && !command.along) closed.add(before);

    if (!command.run?.trim()) out[`${key}.${i}.run`] = 'Falta el comando.';
    else if (command.group && closed.has(command.group)) out[`${key}.${i}.run`] = `Los del grupo «${command.group}» tienen que ir seguidos.`;
  });
}

function composeProblems(file: AppFile, found: ComposeFiles, out: Problems): void {
  if (!file.compose) return;

  const name = composeFileOf(file, found);
  const services = found[name];
  if (!services) {
    out['compose.file'] = name ? 'No está en el repositorio.' : 'Falta elegir el archivo.';
    return;
  }

  file.compose.services?.forEach((service, i, all) => {
    if (!services.some((s) => s.name === service.name)) out[`compose.services.${i}`] = `El compose no tiene el servicio «${service.name ?? ''}».`;
    else if (all.findIndex((s) => s.name === service.name) < i) out[`compose.services.${i}`] = `El servicio «${service.name}» está dos veces.`;
  });
}

// What's wrong with a file, by field (`apps.0.url`). `found`: the compose
// files of the repo; without them, what depends on them isn't checked.
export function problemsOf(file: AppFile, found: ComposeFiles | null): Problems {
  const out: Problems = {};
  if (found) composeProblems(file, found, out);
  commandProblems(file.install, 'install', out);
  commandProblems(file.commands, 'commands', out);
  // The base data is a copy of what the services keep.
  if (!file.compose)
    file.commands?.forEach((command, i) => {
      if (command.data) out[`commands.${i}.run`] ??= 'Sin servicios no hay datos que cargar.';
    });

  if (!file.apps.length && file.agent === undefined) out.apps = 'Falta al menos una aplicación.';
  file.apps.forEach((app, i) => {
    const earlier = file.apps.slice(0, i);
    const name = appNameOf(app);
    if (name && earlier.some((other) => appNameOf(other) === name)) out[`apps.${i}.alias`] = 'Ya hay otra con ese nombre: hace falta un alias distinto.';
    if (!app.run?.trim()) out[`apps.${i}.run`] = 'Falta el comando.';
    if (/^\/|(^|\/)\.\.(\/|$)/.test(app.path?.trim() ?? '')) out[`apps.${i}.path`] = 'Tiene que ser una carpeta del repositorio.';
    const gone = app.needs?.find((needed) => !file.apps.some((other) => appNameOf(other) === needed));
    if (gone !== undefined) out[`apps.${i}.needs`] = `No hay ninguna que se llame «${gone}».`;
    else if (app.needs?.includes(name)) out[`apps.${i}.needs`] = 'No puede necesitarse a sí misma.';

    const url = urlProblem(app);
    if (url) out[`apps.${i}.url`] = url;
    else if (earlier.some((other) => portOf(other) === portOf(app))) out[`apps.${i}.url`] = 'Otra aplicación ya usa ese puerto.';
  });

  return out;
}
