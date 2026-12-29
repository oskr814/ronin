import { describe, expect, it } from 'vitest';
import type { AppFile } from '@ui/app-file/types.js';
import { boxCompose, withReady } from '../box/compose.js';
import { composeNames, definitionsOf, mainApp } from '../box/definition.js';
import { stepsToRerun } from '../manifest.js';
import { waitsFor } from '../step-order.js';

const file: AppFile = {
  compose: { file: 'docker-compose.dev.yml', services: [{ name: 'db' }, { name: 'cache', ready: 'valkey-cli ping' }] },
  install: [
    { run: 'pnpm install', group: 'deps' },
    { run: 'cd services/api && uv sync', group: 'deps' },
  ],
  commands: [
    { run: 'pnpm build:packages' },
    { run: 'pnpm db:migrate', data: true },
    { run: 'pnpm seed:a', group: 'seeds', data: true },
    { run: 'pnpm seed:b', group: 'seeds', data: true },
  ],
  apps: [
    { run: 'cd services/api && uv run main', url: 'http://localhost:4000/health', path: 'services/api' },
    { run: 'pnpm -F dashboard dev', url: 'http://localhost:3000', alias: 'Tablero' },
  ],
};

const label = (step: object) => ('compose' in step ? 'compose' : ((step as { name?: string }).name ?? ''));
const waits = (app: { steps: Parameters<typeof waitsFor>[0] }) =>
  Object.fromEntries(waitsFor(app.steps).map((before, i) => [label(app.steps[i]!), before.map((j) => label(app.steps[j]!))]));

describe('los pasos de un manifiesto', () => {
  it('servicios e instalación a la vez, los comandos en orden y las aplicaciones juntas', () => {
    const app = definitionsOf(file).Tablero!;

    expect(waits(app)).toEqual({
      compose: [],
      'pnpm install': [],
      'cd services/api && uv sync': [],
      'pnpm build:packages': ['compose', 'pnpm install', 'cd services/api && uv sync'],
      'pnpm db:migrate': ['pnpm build:packages'],
      'pnpm seed:a': ['pnpm db:migrate'],
      'pnpm seed:b': ['pnpm db:migrate'],
      'uv run main': ['pnpm seed:a', 'pnpm seed:b'],
      Tablero: ['pnpm seed:a', 'pnpm seed:b'],
      'uv run main responde': ['uv run main'],
      'Tablero responde': ['Tablero'],
    });
  });

  it('cada aplicación tiene los mismos pasos y su propia página', () => {
    const apps = definitionsOf(file);

    expect(Object.keys(apps)).toEqual(['uv run main', 'Tablero']);
    expect(apps['uv run main']!.steps).toBe(apps.Tablero!.steps);
    expect(apps.Tablero).toMatchObject({ path: '.', baseUrl: 'http://127.0.0.1:{{port.3000}}', box: { ports: [4000, 3000] } });
    expect(apps['uv run main']).toMatchObject({ path: 'services/api', baseUrl: 'http://127.0.0.1:{{port.4000}}' });
  });

  it('dos comandos iguales no se confunden', () => {
    const twice = { ...file, commands: [{ run: 'pnpm build' }, { run: 'pnpm build' }] };

    const app = definitionsOf(twice).Tablero!;

    expect(waits(app)['pnpm build (2)']).toEqual(['pnpm build']);
  });

  it('sin compose no espera ningún servicio', () => {
    const app = definitionsOf({ apps: [{ run: 'npm run dev', url: 'http://localhost' }] })['npm run dev']!;

    expect(app.compose).toBeUndefined();
    expect(waits(app)).toEqual({ 'npm run dev': [], 'npm run dev responde': ['npm run dev'] });
    expect(app.baseUrl).toBe('http://127.0.0.1:{{port.80}}');
  });

  it('un campo con un problema no se levanta', () => {
    expect(() => definitionsOf({ apps: [{ run: '', url: 'http://localhost:3000' }] })).toThrow('Falta el comando.');
  });

  it('sin nombrar el compose, cuenta cualquiera de los estándar', () => {
    expect(composeNames(definitionsOf({ ...file, compose: {} }).Tablero!)).toContain('compose.yaml');
    expect(composeNames(definitionsOf(file).Tablero!)).toEqual(['docker-compose.dev.yml']);
  });
});

describe('la página que se abre', () => {
  it('la primera que no es una comprobación', () => {
    expect(mainApp(file)).toBe('Tablero');
  });

  it('la que toca el pull request, si es una sola', () => {
    const pages: AppFile = {
      apps: [
        { run: 'cd web && npm start', url: 'http://localhost:3000' },
        { run: 'cd admin && npm run dev', url: 'http://localhost:3001' },
      ],
    };

    expect(mainApp(pages, ['npm run dev'])).toBe('npm run dev');
    expect(mainApp(pages, ['npm run dev', 'npm start'])).toBe('npm start');
  });
});

describe('lo que vuelve a correr con un commit nuevo', () => {
  const rerun = (changed: string[]) => stepsToRerun(definitionsOf(file).Tablero!, changed)!.map(label);

  it('un cambio de código, solo los comandos que no cargan datos', () => {
    expect(rerun(['apps/dashboard/src/page.tsx'])).toEqual(['pnpm build:packages']);
  });

  it('una migración, también los que cargan datos', () => {
    expect(rerun(['packages/db/migrations/0002.sql'])).toEqual(['pnpm build:packages', 'pnpm db:migrate', 'pnpm seed:a', 'pnpm seed:b']);
  });

  it('las dependencias, la instalación y las aplicaciones', () => {
    expect(rerun(['pnpm-lock.yaml'])).toEqual([
      'pnpm install',
      'cd services/api && uv sync',
      'pnpm build:packages',
      'uv run main',
      'Tablero',
      'uv run main responde',
      'Tablero responde',
    ]);
  });
});

describe('el compose de una preview', () => {
  const resolved = {
    name: 'tienda',
    services: {
      db: { image: 'postgres:16', container_name: 'db', ports: [{ target: 5432, published: '5433', protocol: 'tcp' }] },
      cache: { image: 'valkey/valkey:8', networks: { interna: null } },
      host: { image: 'x', network_mode: 'none' },
    },
    networks: { default: { name: 'tienda_default' }, interna: {} },
  };

  it('se une a la red de la preview y no publica nada en la máquina', () => {
    const { config, services } = boxCompose(resolved, 'ronin-app-x-net');

    expect(services).toEqual([{ port: 5433, host: 'db', to: 5432 }]);
    expect(config).toEqual({
      services: {
        db: { image: 'postgres:16', networks: { default: null } },
        cache: { image: 'valkey/valkey:8', networks: { interna: null, default: null } },
        host: { image: 'x', network_mode: 'none' },
      },
      networks: { default: { name: 'ronin-app-x-net', external: true }, interna: {} },
    });
  });

  it('lo que se escribe en ready reemplaza la comprobación del servicio', () => {
    const { services } = withReady(resolved, { cache: 'test "$HOSTNAME"' });

    expect(services.cache.healthcheck.test).toEqual(['CMD-SHELL', 'test "$$HOSTNAME"']);
    expect(services.db.healthcheck).toBeUndefined();
  });
});
