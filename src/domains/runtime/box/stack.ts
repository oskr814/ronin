import { getFreePort } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';
import { publicUrl } from '../manifest.js';
import { stateDirOf } from '../app/state.js';
import type { AppDefinition, AppState, AppUpOptions, TemplateContext } from '../types.js';
import { makeBox, makeNetwork } from './box.js';
import type { BoxNetwork } from './proxy.js';

// Above the ports an app or a service would have on its localhost.
const FIRST_DOOR = 61_000;

// The app's network, before its compose is written: its services join it.
export const prepareBox = (state: AppState) => makeNetwork(state.project);

// The box with a door for each app: on a port of this host, and with the
// public one it will be published on, which the pages it serves name.
export async function openBox(
  dir: string,
  app: AppDefinition,
  state: AppState,
  ctx: TemplateContext,
  services: BoxNetwork['services'],
  options: AppUpOptions,
): Promise<void> {
  for (const port of app.box!.ports) {
    ctx.port[port] ??= await getFreePort();
    if (options.publicPort) (ctx.publicPorts ??= {})[String(ctx.port[port])] ??= await options.publicPort(ctx.port[port]);
  }
  const apps = app.box!.ports.map((port, i) => ({ listen: FIRST_DOOR + i, port, public: publicUrl(ctx.port[port]!, ctx) }));
  // One port, one owner: the app that has it wins over a service nobody
  // would reach there.
  const own = services.filter((service, i) => !app.box!.ports.includes(service.port) && services.findIndex((s) => s.port === service.port) === i);

  await makeBox(dir, await stateDirOf(dir), state, { apps, services: own }, ctx.port);
}

// The services of the stack that hold the base data: the databases ronin
// knows or, with none, every one.
export async function boxDataServices(state: AppState, known: (services: Record<string, { image?: string }>) => string[]): Promise<string[]> {
  const { services = {} } = JSON.parse(await host().fs.readFile(state.composeFile!, 'utf8')) as { services?: Record<string, { image?: string }> };
  const found = known(services);

  return found.length ? found : Object.keys(services);
}
