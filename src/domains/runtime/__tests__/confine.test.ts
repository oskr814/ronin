import { describe, it, expect } from 'vitest';
import { confineCompose } from '../confine.js';

describe('confineCompose', () => {
  it('lets a stack that only mounts its checkout through', () => {
    expect(() =>
      confineCompose(
        {
          services: {
            db: {
              volumes: [
                { type: 'bind', source: '/wt/agent-x/Dumps' },
                { type: 'volume', source: 'data' },
              ],
            },
            web: {},
          },
        },
        '/wt/agent-x',
      ),
    ).not.toThrow();
  });

  it('refuses what reaches beyond it', () => {
    const resolved = {
      services: {
        db: { volumes: [{ type: 'bind', source: '/repos/acme/tienda/repo/.git' }] },
        web: { privileged: true, network_mode: 'host' },
        side: { volumes: [{ type: 'bind', source: '/wt/agent-xy' }] },
      },
    };
    expect(() => confineCompose(resolved, '/wt/agent-x')).toThrow(
      'db: monta /repos/acme/tienda/repo/.git, fuera del checkout; web: privileged; web: network_mode; side: monta /wt/agent-xy, fuera del checkout',
    );
  });

  it('lets env files, build contexts and file secrets inside the checkout through', () => {
    const resolved = {
      services: {
        api: {
          env_file: [{ path: '/wt/agent-x/api/.env' }],
          build: { context: '/wt/agent-x/api', additional_contexts: { shared: '/wt/agent-x/shared' } },
          volumes: [{ type: 'volume', source: 'data' }],
        },
      },
      volumes: { data: { name: 'x_data' } },
      secrets: { seed: { file: '/wt/agent-x/seed.txt' } },
    };

    expect(() => confineCompose(resolved, '/wt/agent-x')).not.toThrow();
  });

  it('refuses reading files from outside it, or volumes that are not its own and plain', () => {
    const resolved = {
      services: {
        api: { env_file: [{ path: '/data/x.env' }], build: { context: '/claude' }, volumes_from: ['other'] },
        web: { build: { context: '/wt/agent-x', additional_contexts: { up: '/data' } } },
      },
      volumes: { certs: { driver_opts: { type: 'none', o: 'bind', device: '/certs/client' } }, theirs: { external: true }, nfs: { driver: 'nfs' } },
      secrets: { a: { file: '/data/repos.json' }, b: { environment: 'X' } },
      configs: { c: { external: true } },
    };

    expect(() => confineCompose(resolved, '/wt/agent-x')).toThrow(
      'api: volumes_from; api: lee /data/x.env, fuera del checkout; api: construye desde /claude, fuera del checkout; web: construye con /data, fuera del checkout; volumen certs: driver_opts; volumen theirs: external; volumen nfs: driver nfs; secrets a: lee /data/repos.json, fuera del checkout; secrets b: environment; configs c: external',
    );
  });
});
