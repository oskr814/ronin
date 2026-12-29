import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { log } from '@platform/logger.js';
import { host } from '@platform/host/host.js';
import { appEnv } from '../app/env.js';
import { composeVars, reservedVar, type AppVars } from '../app/vars.js';
import type { AppState } from '../types.js';
import type { BoxNetwork } from './proxy.js';

// The box an app runs in (#1586): a container on ronin's Docker with a
// network of its own, which its services join. Every command of the app file
// runs in it, with the checkout at its own path, so two previews have the
// same `localhost:3000` each. Of ronin it has nothing: not its files, its
// processes, nor another preview's checkout.
//
// Its image is the runner's own system (node, pnpm, git…), without ronin or
// what only ronin uses: what a command finds is what it always found. It's
// made once for each version of that system.

const IMAGE = 'ronin-box';
// The home, kept with the app's state: what a package manager downloaded is
// there for the next time.
const HOME = '/home/app';
const LEFT_OUT = [
  ...['proc', 'sys', 'dev', 'run', 'tmp', 'home', 'root', 'data', 'repos', 'claude', 'codex', 'agents', 'certs', 'updates', 'app'],
  ...['var/run', 'var/cache', 'var/lib/apt', 'usr/lib/chromium', 'usr/share/doc', 'usr/share/fonts', 'usr/local/lib/ronin-agents', 'usr/local/libexec/docker'],
  ...['docker', 'tailscale', 'claude', 'codex', 'ronin-act', 'ronin-git', 'ronin-entrypoint'].map((name) => `usr/local/bin/${name}`),
  'usr/bin/gh',
];

const docker = (args: string[], timeout?: number) =>
  host().exec('docker', args, { env: appEnv(), maxBuffer: 16 * 1024 * 1024, ...(timeout ? { timeout } : {}) });
const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

let making: Promise<string> | null = null;

// The image, made if this system's isn't there yet.
export function boxImage(): Promise<string> {
  making ??= makeImage().finally(() => (making = null));

  return making;
}

async function makeImage(): Promise<string> {
  // Anywhere else, `/` is a person's machine.
  if (!process.env.RONIN_DOCKER) throw new Error('las aplicaciones con su propia red solo se levantan en la imagen de Docker');

  const packages = await readFile('/var/lib/dpkg/status');
  const pnpm = await readFile('/usr/local/lib/node_modules/pnpm/package.json').catch(() => '');
  const system = createHash('sha256').update(packages).update(pnpm).update(process.version).update(LEFT_OUT.join()).digest('hex').slice(0, 12);
  const image = `${IMAGE}:${system}`;
  const there = (await docker(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}', IMAGE])).stdout.split('\n').filter(Boolean);
  if (there.includes(image)) return image;

  const began = Date.now();
  const skipped = LEFT_OUT.map((path) => `--exclude=./${path}`).join(' ');
  await host().exec('bash', ['-c', `set -o pipefail; tar -C / --one-file-system ${skipped} -cf - . | docker import - ${image}`], {
    env: appEnv(),
    timeout: 5 * 60_000,
  });
  log.info(`previews: imagen de las aplicaciones lista en ${Math.round((Date.now() - began) / 1000)} s (${image})`);
  // One an app still uses stays: Docker refuses.
  for (const old of there) await docker(['rmi', old]).catch(() => undefined);

  return image;
}

export const boxNetwork = (project: string) => `${project}-net`;
const boxName = (project: string) => `${project}-box`;

export async function makeNetwork(project: string): Promise<void> {
  await docker(['network', 'create', boxNetwork(project)]);
}

async function proxyArgs(): Promise<string[]> {
  // proxy.js in the image; the .ts with tsx.
  const file = fileURLToPath(import.meta.url).replace(/box\.(js|ts)$/, 'proxy.$1');

  return ['node', `--input-type=${file.endsWith('.ts') ? 'module-typescript' : 'module'}`, '-e', await readFile(file, 'utf8')];
}

// The box up, with nothing of the app running yet. `doors`: the port of this
// host each door answers on.
export async function makeBox(dir: string, stateDir: string, state: AppState, network: BoxNetwork, doors: Record<number, number>): Promise<void> {
  const name = boxName(state.project);
  const home = join(stateDir, 'home');
  await host().fs.mkdir(home, { recursive: true });
  if (state.as) await host().exec('chown', [`${state.as.uid}:${state.as.gid}`, home]);

  const args = [
    ...['run', '-d', '--init', '--name', name, '--label', 'ronin.box=1', '--network', boxNetwork(state.project)],
    // `localhost` is 127.0.0.1 and nothing else: an app that listens on it
    // and one that calls it always meet.
    ...['--sysctl', 'net.ipv6.conf.all.disable_ipv6=1', '--security-opt', 'no-new-privileges'],
    ...['--mount', `type=bind,source=${dir},target=${dir}`, '--mount', `type=bind,source=${home},target=${HOME}`],
    ...['--tmpfs', '/tmp:exec,mode=1777', '--shm-size', '512m'],
    ...network.apps.flatMap((app) => ['-p', `127.0.0.1:${doors[app.port]}:${app.listen}`]),
    ...['-e', `RONIN_BOX_NETWORK=${JSON.stringify(network)}`],
  ];
  // Before it exists: what fails halfway still takes it down.
  state.box = name;
  await docker([...args, await boxImage(), ...(await proxyArgs())]);

  if (!state.as) return;
  // A user without a name breaks more than one tool.
  const { uid, gid } = state.as;
  const user = `getent passwd ${uid} >/dev/null || echo 'app:x:${uid}:${gid}:app:${HOME}:/bin/sh' >> /etc/passwd; getent group ${gid} >/dev/null || echo 'app:x:${gid}:' >> /etc/group`;
  await docker(['exec', '-u', '0', name, 'sh', '-c', user]);
}

// `docker exec` of a command in the box, for the host's shell, and the
// environment to run it with. The values of a person's variables go under
// names of ronin's to docker, and get their own inside.
export function inBox(state: AppState, dir: string, command: string, vars: AppVars = {}, opts: { timeoutSeconds?: number; pidFile?: string } = {}) {
  const passed = Object.fromEntries(Object.entries(vars).filter(([name]) => !reservedVar(name)));
  const env = composeVars(passed);
  const taken = Object.keys(passed).map((name) => `export ${name}="$RONIN_APP_VAR_${name}"; unset RONIN_APP_VAR_${name}; `);
  const fixed = { HOME, CI: 'true', LANG: 'C.UTF-8', npm_config_store_dir: `${HOME}/.pnpm-store`, pnpm_config_store_dir: `${HOME}/.pnpm-store` };
  const script = `${taken.join('')}${opts.pidFile ? `echo $$ > ${opts.pidFile}; ` : ''}exec sh -c "$1"`;
  const args = [
    ...['docker', 'exec', '-w', dir],
    ...(state.as ? ['-u', `${state.as.uid}:${state.as.gid}`] : []),
    ...Object.entries(fixed).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
    ...Object.keys(env).flatMap((name) => ['-e', name]),
    state.box!,
    // Ending docker's client doesn't end the command.
    ...(opts.timeoutSeconds ? ['timeout', '-k', '5', String(opts.timeoutSeconds)] : []),
    ...['sh', '-c', script, 'sh', command],
  ];

  return { command: args.map(quote).join(' '), env: appEnv(env) };
}

export const pidFileOf = (name: string) => `/tmp/ronin-${createHash('sha256').update(name).digest('hex').slice(0, 12)}.pid`;

// Ends a process left running in the box, with all it started. Docker gives
// each command a session of its own.
export async function stopInBox(state: AppState, name: string): Promise<void> {
  const file = pidFileOf(name);
  // Not the shell's own `kill`, which doesn't take a group.
  const script = `p=$(cat ${file} 2>/dev/null) || exit 0; k() { /bin/kill "$1" -- "-$p" 2>/dev/null; }; k -TERM; for i in $(seq 50); do k -0 || break; sleep 0.1; done; k -KILL; rm -f ${file}`;
  await docker(['exec', '-u', '0', state.box!, 'sh', '-c', script], 30_000);
}

export const pauseBox = (state: AppState) => docker(['stop', '-t', '2', state.box!]);
// Nothing if it's up.
export const resumeBox = (state: AppState) => docker(['start', state.box!]);

export async function removeBox(state: AppState): Promise<void> {
  await docker(['rm', '-f', '-v', state.box!]).catch((error) => log.error(`no se pudo borrar ${state.box}`, error));
}

// Once its services are down: a network with someone on it stays.
export async function removeNetwork(project: string): Promise<void> {
  await docker(['network', 'rm', '-f', boxNetwork(project)]).catch((error) => log.error(`no se pudo borrar la red de ${project}`, error));
}
