import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import type { AppState } from '@domains/runtime/types.js';
import { appEnv, appProjectName } from './env.js';
import { hasVars, type AppVars } from './vars.js';

// The images an app's stack was last built with, kept under a tag of
// ronin's (#1566). An instance's go with it (appDown), and with the last of
// them its layers: the next preview, all in Docker's cache, still had to
// unpack every one again. With the tag it doesn't, and what changed is still
// for Docker to say. One per app and service: the next one takes its tag.

const KEPT = 'kept';
const MARK = new RegExp(`^ronin-app-.+:${KEPT}$`);

// Nobody previews the app any more.
const UNUSED_MS = 30 * 24 * 60 * 60_000;

const docker = (args: string[]) => host().exec('docker', args, { env: appEnv() });

// Once its stack is up. Only on ronin's own Docker, the one pruneKeptImages
// clears; and not with a person's variables, which a build may leave in it.
// Never fails the app.
export async function keepImages(state: AppState, vars: AppVars | undefined): Promise<void> {
  if (!process.env.DOCKER_HOST || !state.instance || !state.composeFile || hasVars(vars)) return;

  try {
    const { services = {} } = JSON.parse(await host().fs.readFile(state.composeFile, 'utf8')) as {
      services?: Record<string, { build?: unknown; image?: string }>;
    };
    // One with a name of its own isn't removed with the stack.
    const built = Object.keys(services).filter((name) => services[name]!.build && !services[name]!.image);
    for (const name of built) await docker(['tag', `${state.project}-${name}`, `${appProjectName(state.appName)}-${name}:${KEPT}`]);
  } catch (error) {
    log.error(`aplicación ${state.appName}: no se pudieron guardar sus imágenes, la próxima preview las vuelve a armar`, error);
  }
}

// The images an instance built, once its stack is down (#730). By name:
// `compose down --rmi local` finds them by the project's label and removes
// only the first tag of each, which may be the kept one.
export async function removeImages(project: string): Promise<void> {
  const { stdout } = await docker(['images', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Repository}}:{{.Tag}}']);
  const own = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((ref) => ref.startsWith(`${project}-`));
  if (own.length) await docker(['rmi', ...own]);
}

// The ones tagged long ago. Returns how many went.
export async function pruneKeptImages(now = Date.now()): Promise<number> {
  const { stdout } = await docker(['images', '--format', '{{.Repository}}:{{.Tag}}']);
  const kept = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((ref) => MARK.test(ref));

  let removed = 0;
  for (const ref of kept) {
    // «2026-12-28 18:42:27.800834993 +0000 UTC»: its day is enough.
    const tagged = Date.parse((await docker(['image', 'inspect', ref, '--format', '{{.Metadata.LastTagTime}}'])).stdout.trim().slice(0, 10));
    if (Number.isNaN(tagged) || now - tagged < UNUSED_MS) continue;

    await docker(['rmi', ref]);
    removed++;
  }

  return removed;
}
