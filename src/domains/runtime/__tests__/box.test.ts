import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { boxImage, inBox, pidFileOf } from '../box/box.js';
import type { AppState } from '../types.js';

const state: AppState = {
  appName: 'Tienda',
  project: 'ronin-app-tienda-pr-7',
  box: 'ronin-app-tienda-pr-7-box',
  processes: [],
  as: { name: 'agent-1', uid: 6501, gid: 11500, home: '/home/agent-1' },
};

// What the host's shell hands to docker.
const words = async (command: string) => {
  const { stdout } = await promisify(execFile)('sh', ['-c', `set -- ${command}; printf '%s\\0' "$@"`]);

  return stdout.split('\0').slice(0, -1);
};

describe('un comando dentro del contenedor de la preview', () => {
  it('corre en el checkout, como su usuario y entero', async () => {
    const run = `cd api && echo "it's" $HOME | cat`;

    const args = await words(inBox(state, '/repos/wt/pr-7', run).command);

    expect(args.slice(0, 6)).toEqual(['docker', 'exec', '-w', '/repos/wt/pr-7', '-u', '6501:11500']);
    expect(args.slice(-5)).toEqual(['sh', '-c', 'exec sh -c "$1"', 'sh', run]);
    expect(args).toContain('HOME=/home/app');
  });

  it('el valor de una variable no aparece en el comando, y las reservadas no pasan', async () => {
    const { command, env } = inBox(state, '/repos/wt/pr-7', 'npm start', { CLAVE: 'muy-secreta', DOCKER_HOST: 'tcp://otro' });

    expect(command).not.toContain('muy-secreta');
    expect(command).toContain('export CLAVE="$RONIN_APP_VAR_CLAVE"');
    expect(env.RONIN_APP_VAR_CLAVE).toBe('muy-secreta');
    expect(env.CLAVE).toBeUndefined();
    expect(command).not.toContain('DOCKER_HOST');
  });

  it('uno que queda corriendo deja su número, y uno que termina tiene un tiempo límite', () => {
    const file = pidFileOf('pnpm -F dashboard dev');

    expect(file).toMatch(/^\/tmp\/ronin-[0-9a-f]{12}\.pid$/);
    expect(inBox(state, '/d', 'x', {}, { pidFile: file }).command).toContain(`echo $$ > ${file}; `);
    expect(inBox(state, '/d', 'x', {}, { timeoutSeconds: 60 }).command).toContain(`'timeout' '-k' '5' '60'`);
  });

  it('fuera de la imagen no empaqueta el sistema de nadie', async () => {
    await expect(boxImage()).rejects.toThrow('imagen de Docker');
  });
});
