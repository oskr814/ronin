import { activeRepo } from '@platform/agents/repo-context.js';
import { AGENT_ENV_KEYS } from '@platform/agents/sealed-env.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';

// The env the app's own commands run with, docker's CLI included — which
// fills a compose file's ${…} from it: built from scratch, not ronin's minus
// a list, so neither a dev server nor a compose file of a PR's head can name
// one of ronin's settings and get it. NODE_ENV stays out too: it's ronin's
// own (the image sets it to production), and under it `pnpm install` skips
// the devDependencies a dev server needs.
const APP_ENV_KEYS = [...AGENT_ENV_KEYS, 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_CONFIG', 'DOCKER_BUILDKIT', 'BUILDKIT_PROGRESS'];

// CI=true, as nobody is there to answer: when a worktree's node_modules was
// installed another way (without its devDependencies, before NODE_ENV went),
// `pnpm install` asks before reinstalling it from scratch, and with no
// terminal it exits 0 having installed nothing — the dev server then isn't
// found. Under CI it reinstalls without asking. APP_PROCESS_ENV marks them as
// the app's, so the runner's drain doesn't wait on a dev server.
export function appEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of APP_ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, { CI: 'true', [APP_PROCESS_ENV]: '1' }, extra);
  return env;
}

// A compose project per app, not per run: the images it builds (the API's
// Dockerfile, for one) are tagged with the project name, so a stable name
// keeps them cached between runs. One instance of each app at a time, unless
// the caller names its own (a /preview runs one per PR).
export function appProjectName(appName: string, instance?: string): string {
  const slug = [activeRepo().productRepo, appName, instance]
    .filter(Boolean)
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  return `ronin-app-${slug}`;
}

// How long a service is looked at closely while it starts, and how often.
const START_PERIOD = '30s';
const START_INTERVAL = '500ms';

// Docker looks at a service's health on its interval, the first time too: a
// database ready in one second holds whatever waits for it the five or ten
// of its interval (#1566). While it starts, it's looked at every half second
// instead. Failing then counts for nothing, so one that never gets well is
// said to be so 30 s later at most. What the compose sets for it stays.
export function quickHealth(config: any): any {
  const services = Object.entries<any>(config.services ?? {}).map(([name, service]) => {
    const own = service.healthcheck;
    if (!own || own.disable || own.start_interval) return [name, service];

    return [name, { ...service, healthcheck: { ...own, start_period: own.start_period ?? START_PERIOD, start_interval: START_INTERVAL } }];
  });

  return { ...config, services: Object.fromEntries(services) };
}

// Compose resolves a volume or a network to its whole name, with the project
// it took from the file or its folder, and `-p` doesn't change it afterwards:
// two previews, or two runs, would share them (#1644, #1648). Without it, each
// project has its own. An external one is the machine's, by its name.
export const ownNames = (resources: Record<string, any> = {}) =>
  Object.fromEntries(
    Object.entries(resources).map(([key, resource]) => {
      if (!resource || resource.external) return [key, resource];

      const { name: _, ...rest } = resource;

      return [key, rest];
    }),
  );

// Takes `docker compose config --format json` (every path already absolute,
// every variable resolved) and makes it safe to run next to anything else on
// this host: a published port becomes a free one, and a fixed container_name
// goes away so the project name scopes it, like those of its volumes and
// networks (ownNames). shoppingcart's dev compose pins both ("web" on 5000,
// "postgres-ecommerce" on 5434), so a human's own stack would otherwise
// collide with ronin's. Returns the host port each service's container port
// ended up on.
export async function rewriteComposeConfig(
  resolved: any,
  freePort: () => Promise<number>,
): Promise<{ config: any; ports: Record<string, Record<string, number>> }> {
  const ports: Record<string, Record<string, number>> = {};
  const services: Record<string, any> = {};
  for (const [name, service] of Object.entries<any>(resolved.services ?? {})) {
    const { container_name: _, ...rest } = service;
    if (Array.isArray(service.ports)) {
      rest.ports = [];
      for (const port of service.ports) {
        const published = await freePort();
        rest.ports.push({ ...port, published: String(published), host_ip: '127.0.0.1' });
        (ports[name] ??= {})[String(port.target)] = published;
      }
    }
    services[name] = rest;
  }
  // `name` is replaced by the -p flag; dropping it keeps the file valid
  // whatever project it ends up running under.
  const { name: _name, ...rest } = resolved;
  const config = {
    ...rest,
    services,
    ...(rest.volumes ? { volumes: ownNames(rest.volumes) } : {}),
    ...(rest.networks ? { networks: ownNames(rest.networks) } : {}),
  };

  return { config, ports };
}
