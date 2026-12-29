import { describe, it, expect } from 'vitest';
import { bringsApps } from '@ui/app-file/read.js';
import { OLD_MANIFEST, parseAppManifest, publicUrl, renderTemplate, stepsToRerun } from '../manifest.js';
import type { AppStep } from '../types.js';

const FILE = { compose: { file: 'compose.yml' }, install: [{ run: 'pnpm install' }], apps: [{ run: 'pnpm dev', url: 'http://localhost:3000', alias: 'web' }] };
const OLD = { apps: { web: { path: 'apps/web', steps: [{ name: 'web', start: 'vite' }] } } };

describe('parseAppManifest', () => {
  it('gives the definition of each app of the file', () => {
    const { apps } = parseAppManifest(JSON.stringify(FILE));

    expect(Object.keys(apps)).toEqual(['web']);
    expect(apps.web).toMatchObject({ compose: { files: ['compose.yml'] }, box: { ports: [3000] } });
  });

  it('says that one of the format before has to be written again, and where', () => {
    expect(() => parseAppManifest(JSON.stringify(OLD))).toThrow(OLD_MANIFEST);
    expect(OLD_MANIFEST).toContain('Ajustes');
  });

  it("takes a repo that only prepares the agent's environment, with no app (#1044)", () => {
    const parsed = parseAppManifest('{"agent": {"setup": {"steps": [{"run": "mise install"}]}}}');

    expect(parsed.apps).toEqual({});
  });

  it('rejects an agent setup that is wrong, next to valid apps', () => {
    const raw = JSON.stringify({ ...FILE, agent: { setup: { steps: [{ run: 'x' }], env: { PATH: '/x' } } } });

    expect(() => parseAppManifest(raw)).toThrow(/ronin\.app\.json\.agent\.setup\.env no puede definir PATH/);
  });

  it('rejects invalid JSON, a field it does not know and one without apps', () => {
    expect(() => parseAppManifest('{')).toThrow(/no es JSON válido/);
    expect(() => parseAppManifest(JSON.stringify({ ...FILE, users: [] }))).toThrow(/«users» no es un campo/);
    expect(() => parseAppManifest('{}')).toThrow(/Falta apps/);
  });
});

it('bringsApps leaves out the format before and a file with only `agent`, not one with an error', () => {
  const files = [FILE, OLD, { agent: { setup: {} } }, { ...FILE, users: [] }];

  expect(files.map((file) => bringsApps(JSON.stringify(file)))).toEqual([true, false, false, true]);
});

describe('stepsToRerun', () => {
  const install: AppStep = { name: 'deps', run: 'pnpm install', rerunOn: ['pnpm-lock.yaml'] };
  const migrate: AppStep = { name: 'migraciones', run: 'pnpm migrate', rerunOn: ['apps/api/src/migrations/**'] };
  const api: AppStep = { name: 'api', start: 'pnpm start', rerunOn: ['pnpm-lock.yaml', 'packages/types/**'] };
  const web: AppStep = { name: 'web', start: 'vite' };

  it('picks, in order, the steps whose globs match a changed file', () => {
    const app = { steps: [install, migrate, api, web] };

    expect(stepsToRerun(app, ['pnpm-lock.yaml', 'apps/web/src/a.tsx'])).toEqual([install, api]);
    expect(stepsToRerun(app, ['apps/api/src/migrations/1700-add-x.ts'])).toEqual([migrate]);
  });

  it('runs nothing when only code the dev servers reload changed', () => {
    expect(stepsToRerun({ steps: [install, migrate, api, web] }, ['apps/web/src/a.tsx'])).toEqual([]);
  });
});

it('renderTemplate puts the port of this host, and fails on one the app does not have', () => {
  const ctx = { port: { 3000: 41234 } };

  expect(renderTemplate('http://127.0.0.1:{{port.3000}}/health', ctx)).toBe('http://127.0.0.1:41234/health');
  expect(() => renderTemplate('http://127.0.0.1:{{port.4000}}', ctx)).toThrow('4000');
});

it('publicUrl is loopback without a public host, and with one its port and scheme (#596)', () => {
  const publicPorts = { 41234: 20001 };

  expect(publicUrl(41234, {})).toBe('http://127.0.0.1:41234');
  expect(publicUrl(41234, { publicHost: 'h.ts.net' })).toBe('https://h.ts.net:41234');
  expect(publicUrl(41234, { publicHost: 'h.ts.net', publicPorts })).toBe('https://h.ts.net:20001');
  expect(publicUrl(41234, { publicHost: 'preview.localhost', publicScheme: 'http', publicPorts })).toBe('http://preview.localhost:20001');
});
