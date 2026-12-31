import type { BoxNetwork } from './proxy.js';

// Compose resolves a volume or a network to its whole name, with the project
// it took from the file or its folder, and `-p` doesn't change it afterwards:
// two previews would share them (#1644). Without it, each project has its own.
// An external one is the machine's, by its name.
const ownNames = (resources: Record<string, any> = {}) =>
  Object.fromEntries(
    Object.entries(resources).map(([key, resource]) => {
      if (!resource || resource.external) return [key, resource];

      const { name: _, ...rest } = resource;

      return [key, rest];
    }),
  );

// The app's resolved compose for its box: the services on the box's network
// besides their own, and no port of theirs on this host, since the box
// forwards them (proxy.ts), and its volumes and networks its own. Returns the ones to forward.
export function boxCompose(resolved: any, network: string): { config: any; services: BoxNetwork['services'] } {
  const forwarded: BoxNetwork['services'] = [];
  const services = Object.fromEntries(
    Object.entries<any>(resolved.services ?? {}).map(([name, service]) => {
      const { container_name: _, ports = [], ...rest } = service;
      for (const port of ports) {
        // A published range is resolved to one entry for each.
        const published = Number(port.published || port.target);
        if ((port.protocol ?? 'tcp') === 'tcp' && Number.isInteger(published)) forwarded.push({ port: published, host: name, to: Number(port.target) });
      }

      return [name, rest.network_mode ? rest : { ...rest, networks: { ...rest.networks, default: rest.networks?.default ?? null } }];
    }),
  );
  const { name: _name, ...rest } = resolved;

  const config = {
    ...rest,
    services,
    ...(rest.volumes ? { volumes: ownNames(rest.volumes) } : {}),
    networks: { ...ownNames(rest.networks), default: { name: network, external: true } },
  };

  return { config, services: forwarded };
}

// What a person says makes a service ready, run in its container. `$` is
// its shell's, not the compose file's.
export function withReady(config: any, ready: Record<string, string>): any {
  const services = Object.fromEntries(
    Object.entries<any>(config.services ?? {}).map(([name, service]) => {
      if (!ready[name]) return [name, service];

      const healthcheck = { test: ['CMD-SHELL', ready[name].replaceAll('$', '$$$$')], interval: '1s', timeout: '5s', retries: 120 };

      return [name, { ...service, healthcheck }];
    }),
  );

  return { ...config, services };
}
