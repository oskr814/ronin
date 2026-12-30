import { host } from '@platform/host/host.js';

// The app's compose files resolved by Docker, with only the services the
// manifest asks for (`compose.services`, #1565) and what they depend on. The
// others aren't in the file ronin runs: they aren't built, started or watched.
//
// Compose is the one that filters, by name: naming a service turns its
// profiles on (#1636) and leaves out the volumes and secrets of the rest.
// With `--profile '*'`, what nobody asked for would come too.

export interface ComposeSource {
  dir: string;
  files: string[];
  env: NodeJS.ProcessEnv;
}

const compose = async ({ dir, files, env }: ComposeSource, profiles: string[], args: string[]) => {
  const all = ['compose', ...files.flatMap((f) => ['-f', f]), ...profiles, 'config', '--no-env-resolution', ...args];

  return (await host().exec('docker', all, { cwd: dir, env, maxBuffer: 16 * 1024 * 1024 })).stdout;
};

// Every service there is, whatever its profiles: only to tell what's wrong
// with a name. Null when Docker can't read the compose that way either.
const everyService = (source: ComposeSource): Promise<string[] | null> =>
  compose(source, ['--profile', '*'], ['--services']).then(
    (out) => out.split('\n').filter(Boolean).sort(),
    () => null,
  );

// The services whose image one of `config`'s is built from. Compose doesn't
// count them among what a service needs.
function builtFrom(config: any): string[] {
  const contexts = Object.values<any>(config.services ?? {}).flatMap((service) => Object.values<unknown>(service.build?.additional_contexts ?? {}));

  return contexts.flatMap((from) => (typeof from === 'string' && from.startsWith('service:') ? [from.slice('service:'.length)] : []));
}

// Docker's error, said with what the manifest can do about it.
async function explained(error: unknown, source: ComposeSource, wanted: string[]): Promise<unknown> {
  const { stderr, message } = error as { stderr?: string; message?: string };
  const said = stderr || message || '';
  const missing = /no such service: (\S+)/.exec(said)?.[1];
  const [, dependent, needed] = /service "([^"]+)" depends on undefined service "([^"]+)"/.exec(said) ?? [];
  if (!missing && !needed) return error;

  const all = await everyService(source);
  if (!all) return error;

  if (missing && all.includes(missing))
    return new Error(
      `compose.services: falta nombrar el servicio "${missing}". Lo necesita uno de los que se piden (${wanted.join(', ')}) y tiene otro perfil (\`profiles\`)`,
    );
  if (missing && wanted.includes(missing))
    return new Error(`compose.services: el compose de la aplicación no tiene el servicio "${missing}"; tiene: ${all.join(', ')}`);
  if (needed && all.includes(needed))
    return new Error(
      `el compose de la aplicación no se puede usar: falta el servicio "${needed}", del que depende "${dependent}". Tiene un perfil (\`profiles\`) que "${dependent}" no tiene, y Docker rechaza el archivo aunque se nombren los dos`,
    );

  return error;
}

async function onlyNamed(source: ComposeSource, wanted: string[]): Promise<any> {
  const names = new Set(wanted);
  for (;;) {
    const config = JSON.parse(await compose(source, [], ['--format', 'json', ...names]));
    const more = builtFrom(config).filter((name) => !config.services?.[name] && !names.has(name));
    if (more.length === 0) return config;

    more.forEach((name) => names.add(name));
  }
}

// Without `wanted`, the ones that have no profile, as `docker compose up`.
export async function resolveCompose(source: ComposeSource, wanted: string[] | undefined): Promise<any> {
  // No name at all is every service for Docker, and none for the manifest.
  if (!wanted?.length) {
    const config = JSON.parse(await compose(source, [], ['--format', 'json']));

    return wanted ? { ...config, services: {} } : config;
  }

  let config: any;
  try {
    config = await onlyNamed(source, wanted);
  } catch (error) {
    throw await explained(error, source, wanted);
  }
  // The file ronin runs has only these: with a profile, a plain `up` would
  // leave them out.
  const services = Object.entries<any>(config.services ?? {}).map(([name, { profiles: _, ...service }]) => [name, service]);

  return { ...config, services: Object.fromEntries(services) };
}
