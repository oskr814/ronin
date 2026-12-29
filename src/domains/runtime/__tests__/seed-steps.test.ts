import { describe, expect, it } from 'vitest';
import { parseAppManifest, stepsToRerun } from '../manifest.js';
import { dataServices, liveSteps, upSteps, withDatabaseHealth } from '../seed-steps.js';
import { waitsFor } from '../step-order.js';
import type { AppStep } from '../types.js';

// The manifest's `seed` (#1586): what it accepts, and where it goes among the steps.

const manifest = (app: object) =>
  JSON.stringify({
    apps: {
      web: {
        path: 'apps/web',
        compose: { files: ['compose.yml'] },
        steps: [{ name: 'deps', run: 'pnpm install' }, { compose: 'up' }, { name: 'web', start: 'pnpm dev' }],
        seed: { run: 'npm run db:setup' },
        baseUrl: 'http://127.0.0.1:{{port.web}}',
        users: [{ role: 'Ventas', username: 'persona@gmail.com', password: 'x' }],
        login: [{ goto: '/login' }],
        ...app,
      },
    },
  });
const parse = (app: object = {}) => parseAppManifest(manifest(app)).apps.web!;
const label = (step: AppStep) => ('compose' in step ? (step.services ? `compose ${step.services.join()}` : 'compose') : step.name);
const AFTER = [
  { name: 'deps', run: 'pnpm install', after: [] },
  { compose: 'up', after: [] },
  { name: 'web', start: 'pnpm dev', after: ['deps', 'compose'] },
];

describe('the seed of a manifest', () => {
  it('is a step like any other, with the services that hold the data', () => {
    const app = parse({ seed: { run: 'make seed', cwd: 'apps/api', timeoutSeconds: 90, services: ['db'] } });

    expect(app.seed).toMatchObject({ name: 'seed', run: 'make seed', cwd: 'apps/api', timeoutSeconds: 90, services: ['db'] });
  });

  it.each([
    ['without its command', { seed: {} }, 'seed.run'],
    ['without a compose step', { compose: undefined, steps: [{ name: 'web', start: 'pnpm dev' }] }, 'necesita un paso "compose"'],
    ['with a snapshot', { steps: [{ compose: 'up' }, { name: 'x', run: 'y' }], snapshot: { after: 'x', services: ['db'] } }, 'no van juntos'],
    ['with a step of its name', { steps: [{ compose: 'up' }, { name: 'seed', run: 'y' }] }, 'ya hay un paso con name "seed"'],
    [
      'waiting for a step that comes later',
      { steps: [{ compose: 'up' }, { name: 'deps', run: 'y' }], seed: { run: 'x', after: ['deps'] } },
      'no hay un paso con name "deps"',
    ],
  ])('is refused %s', (_, app, message) => {
    expect(() => parse(app)).toThrow(message);
  });
});

describe('upSteps', () => {
  it('runs the seed once the data services are up, before the rest of the stack', () => {
    const steps = upSteps(parse(), ['db']);

    expect(steps.map(label)).toEqual(['deps', 'compose db', 'seed', 'compose', 'web']);
  });

  it('with after, the seed waits only for the data services and what it names, and the stack for the seed', () => {
    const steps = upSteps(parse({ steps: AFTER, seed: { run: 'x', after: ['compose', 'deps'] } }), ['db']);

    const waits = Object.fromEntries(waitsFor(steps).map((of, i) => [label(steps[i]!), of.map((j) => label(steps[j]!))]));

    expect(waits).toEqual({ deps: [], 'compose db': [], seed: ['compose db', 'deps'], compose: ['seed'], web: ['deps', 'compose'] });
  });

  it('is the steps as they are without a seed', () => {
    const app = parse({ seed: undefined });

    expect(upSteps(app, [])).toBe(app.steps);
    expect(liveSteps(app)).toBe(app.steps);
  });
});

it('a commit runs the seed again on the app up only when its rerunOn says so', () => {
  const quiet = parse();
  const watching = parse({ seed: { run: 'x', rerunOn: ['db/**'] } });

  expect(stepsToRerun(quiet, ['db/002.sql'])).toBeNull();
  expect(stepsToRerun(watching, ['db/002.sql'])).toEqual([watching.seed]);
  expect(stepsToRerun(watching, ['src/a.ts'])).toEqual([]);
});

describe('dataServices', () => {
  const services = { web: { image: 'node:24' }, db: { image: 'docker.io/library/postgres:17' }, cache: { image: 'redis:7' }, old: { image: 'mysql:8' } };

  it('are the databases of the stack, or the ones the manifest names', () => {
    expect(dataServices({ run: 'x' }, services)).toEqual(['db', 'old']);
    expect(dataServices({ run: 'x', services: ['cache'] }, services)).toEqual(['cache']);
  });

  it('says so when it knows none, or the one named is not there', () => {
    expect(() => dataServices({ run: 'x' }, { web: { image: 'node:24' } })).toThrow('hay que nombrarla en seed.services');
    expect(() => dataServices({ run: 'x', services: ['pg'] }, services)).toThrow('no tiene "pg"');
  });
});

it('withDatabaseHealth gives a check to a data service without one, and leaves the rest', () => {
  const own = { image: 'postgres:17', healthcheck: { disable: true } };

  const { services } = withDatabaseHealth({ services: { db: { image: 'postgres:17' }, own, web: { image: 'node:24' } } }, ['db', 'own']);

  expect(services!.db).toMatchObject({ healthcheck: { test: ['CMD-SHELL', expect.stringContaining('pg_isready -h 127.0.0.1')] } });
  expect(services!.own).toBe(own);
  expect(services!.web).toEqual({ image: 'node:24' });
});
