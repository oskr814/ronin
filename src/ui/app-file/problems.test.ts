import { describe, expect, it } from 'vitest';
import { broughtBy, composeFileNames, composeFileOf, startCompose } from './compose.js';
import { appNameOf, portOf, problemsOf } from './problems.js';
import type { AppFile, ComposeFiles } from './types.js';

const FOUND: ComposeFiles = {
  'docker-compose.dev.yml': [
    { name: 'db', image: 'postgres:16', check: 'pg_isready' },
    { name: 'cache', image: 'valkey/valkey:8', check: null },
    { name: 'cola', image: 'northwind/cola:2', check: null, dependsOn: ['db', 'cache'] },
  ],
};
const APP = { run: 'npm run dev', url: 'http://localhost:3000' };
const file = (given: Partial<AppFile>): AppFile => ({ apps: [APP], ...given });

describe('problemsOf', () => {
  it('finds none in a good file, with services or without', () => {
    const withServices = file({ compose: { file: 'docker-compose.dev.yml', services: [{ name: 'db' }] }, commands: [{ run: 'migrar', data: true }] });

    const found = [problemsOf(withServices, FOUND), problemsOf(file({}), FOUND)];

    expect(found).toEqual([{}, {}]);
  });

  it('says which app it needs is not there, and which folder is not of the repository', () => {
    const app = (path: string, needs?: string[]) => ({ ...APP, alias: 'tienda', path, ...(needs ? { needs } : {}) });

    const of = (given: object) => problemsOf(file({ apps: [given as never] }), null);

    expect(of(app('apps/tienda', ['api']))).toEqual({ 'apps.0.needs': 'No hay ninguna que se llame «api».' });
    expect(of(app('./apps/tienda/', ['tienda']))).toEqual({ 'apps.0.needs': 'No puede necesitarse a sí misma.' });
    expect(of(app('/srv/tienda'))).toEqual({ 'apps.0.path': 'Tiene que ser una carpeta del repositorio.' });
    expect(of(app('../tienda'))).toEqual({ 'apps.0.path': 'Tiene que ser una carpeta del repositorio.' });
  });

  it('says what is missing in each field', () => {
    const empty = file({ install: [{ run: ' ' }], commands: [{ run: '' }], apps: [{ run: '', url: '' }] });

    const problems = problemsOf(empty, FOUND);

    expect(problems).toEqual({
      'install.0.run': 'Falta el comando.',
      'commands.0.run': 'Falta el comando.',
      'apps.0.run': 'Falta el comando.',
      'apps.0.url': 'Falta la URL.',
    });
  });

  it('checks the compose against the ones of the repo, only when it knows them', () => {
    const wrong = file({ compose: { file: 'otro.yml' } });
    const noService = file({ compose: { file: 'docker-compose.dev.yml', services: [{ name: 'db' }, { name: 'redis' }, { name: 'db' }] } });
    const unnamed = file({ compose: {} });

    const problems = [problemsOf(wrong, FOUND), problemsOf(noService, FOUND), problemsOf(unnamed, FOUND), problemsOf(wrong, null)];

    expect(problems).toEqual([
      { 'compose.file': 'No está en el repositorio.' },
      { 'compose.services.1': 'El compose no tiene el servicio «redis».', 'compose.services.2': 'El servicio «db» está dos veces.' },
      { 'compose.file': 'Falta elegir el archivo.' },
      {},
    ]);
  });

  it('wants the commands of a group together', () => {
    const apart = file({ commands: [{ run: 'a', group: 'x' }, { run: 'b' }, { run: 'c', group: 'x' }] });

    const problems = problemsOf(apart, FOUND);

    expect(problems).toEqual({ 'commands.2.run': 'Los del grupo «x» tienen que ir seguidos.' });
  });

  it('has no data to load without services', () => {
    const problems = problemsOf(file({ commands: [{ run: 'sembrar', data: true }] }), FOUND);

    expect(problems).toEqual({ 'commands.0.run': 'Sin servicios no hay datos que cargar.' });
  });

  it('takes a URL without a port as the 80, and a port only once', () => {
    const urls = ['http://localhost', 'http://localhost:80/salud', 'localhost:3000', 'http://localhost:99999'];
    const apps = urls.map((url, i) => ({ run: `app ${i}`, url }));

    const problems = problemsOf(file({ apps }), FOUND);

    expect(apps.map(portOf)).toEqual([80, 80, null, null]);
    expect(problems).toEqual({
      'apps.1.url': 'Otra aplicación ya usa ese puerto.',
      'apps.2.url': 'Tiene que empezar con http://localhost.',
      'apps.3.url': 'Ese puerto no existe.',
    });
  });

  it('names an app by its alias, or by its command without the folder', () => {
    const apps = [
      { run: 'cd services/api && npm start', url: 'http://localhost:4000' },
      { run: 'npm start', url: 'http://localhost:4001' },
      { run: 'npm start', url: 'http://localhost:4002', alias: 'Panel' },
    ];

    const problems = problemsOf(file({ apps }), FOUND);

    expect(apps.map(appNameOf)).toEqual(['npm start', 'npm start', 'Panel']);
    expect(problems).toEqual({ 'apps.1.alias': 'Ya hay otra con ese nombre: hace falta un alias distinto.' });
  });
});

describe('the compose of an app file', () => {
  it('is the one it names, or the standard one, which goes first', () => {
    const several: ComposeFiles = { 'a.compose.yml': [], 'docker-compose.yml': [], 'compose.yaml': [] };

    const names = composeFileNames(several);

    expect(names).toEqual(['compose.yaml', 'a.compose.yml', 'docker-compose.yml']);
    expect(composeFileOf(file({ compose: {} }), several)).toBe('compose.yaml');
    expect(composeFileOf(file({ compose: { file: 'a.compose.yml' } }), several)).toBe('a.compose.yml');
  });

  it('starts chosen when there is only one, and without services when there is none', () => {
    const starts = [startCompose({}), startCompose(FOUND), startCompose({ 'compose.yml': [] }), startCompose({ 'x/compose.yml': [], 'y/compose.yml': [] })];

    expect(starts).toEqual([{}, { compose: { file: 'docker-compose.dev.yml' } }, { compose: {} }, { compose: {} }]);
  });

  it('tells what a service brings with it, even when they depend on each other', () => {
    const loop: ComposeFiles = { 'compose.yml': ['a', 'b'].map((name) => ({ name, image: '', check: null, dependsOn: [name === 'a' ? 'b' : 'a'] })) };

    const brought = [broughtBy('cola', 'docker-compose.dev.yml', FOUND), broughtBy('a', 'compose.yml', loop)];

    expect(brought).toEqual([['db', 'cache'], ['b']]);
  });
});
