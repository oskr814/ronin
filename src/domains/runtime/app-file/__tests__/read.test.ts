import { describe, expect, it } from 'vitest';
import { readAppFile, writeAppFile } from '../read.js';
import type { AppFile } from '../types.js';

// The app file's text (#1586): what's accepted, and what a person reads when
// it isn't.

const FILE: AppFile = {
  compose: { file: 'docker-compose.dev.yml', services: [{ name: 'db' }, { name: 'cache', ready: 'valkey-cli ping' }] },
  install: [{ run: 'npm install' }],
  commands: [{ run: 'npm run migrate', data: true }],
  apps: [{ run: 'npm run dev', url: 'http://localhost:3000', alias: 'Tienda' }],
};

describe('readAppFile', () => {
  it('reads what it wrote', () => {
    const text = writeAppFile(FILE);

    const read = readAppFile(text);

    expect(read).toEqual({ file: FILE });
  });

  it('keeps how the repo is prepared for the agents, with or without apps', () => {
    const agent = { setup: { steps: [{ run: 'mise install' }] } };

    const alone = readAppFile(JSON.stringify({ agent }));
    const along = readAppFile(JSON.stringify({ ...FILE, agent }));

    expect(alone.file).toEqual({ agent, apps: [] });
    expect(along.file).toEqual({ ...FILE, agent });
  });

  it('says that the format before this one has to be written again', () => {
    const before = JSON.stringify({ apps: { web: { path: 'web', steps: [] } } });

    const read = readAppFile(before);

    expect(read.error).toMatch(/formato anterior/);
  });

  it.each([
    ['{\n  "apps": [\n    { "run": "npm run dev" "url": "x" }\n  ]\n}', 'No es un JSON válido: hay un error en la línea 3.'],
    ['{\n  "apps": [],\n}', 'No es un JSON válido: hay un error en la línea 3.'],
    ['', 'No es un JSON válido: hay un error en la línea 1.'],
    ['[]', 'Tiene que ser un objeto con apps.'],
    ['{}', 'Falta apps, con al menos una aplicación.'],
    ['{"apps": [], "seed": {}}', '«seed» no es un campo de este archivo.'],
    ['{"apps": [], "compose": []}', 'compose tiene que ser un objeto.'],
    ['{"apps": [], "compose": {"files": []}}', '«files» no es un campo de compose.'],
    ['{"apps": [], "compose": {"services": ["db"]}}', 'compose.services[0] tiene que ser un objeto.'],
    ['{"apps": [], "install": "npm install"}', 'install tiene que ser una lista.'],
    ['{"apps": [], "install": [{"run": "x", "data": true}]}', '«data» no es un campo de install[0].'],
    ['{"apps": [], "commands": [{"run": "x", "data": "sí"}]}', 'commands[0].data tiene que ser true o false.'],
    ['{"apps": [{"run": 3}]}', 'apps[0].run tiene que ser un texto.'],
  ])('explains what is wrong with %s', (text, message) => {
    const read = readAppFile(text);

    expect(read.error).toContain(message);
  });
});
