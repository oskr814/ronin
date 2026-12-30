// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import type { Repo } from '@apps/dashboard/src/pages/settings/model.js';
import { ManifestEditor } from './ManifestEditor.js';

// The repo's manifest as a form and as JSON (#1586). Invented data.
const FILE = {
  compose: { file: 'docker-compose.dev.yml', services: [{ name: 'db' }] },
  install: [{ run: 'npm install' }],
  commands: [{ run: 'npm run migrate', data: true }, { run: 'npm run seed' }],
  apps: [
    { run: 'npm run api', url: 'http://localhost:4000' },
    { run: 'npm run dev', url: 'http://localhost:3000', alias: 'Tienda' },
  ],
};
const COMPOSE = { 'docker-compose.dev.yml': [{ name: 'db', image: 'postgres:16', check: 'pg_isready' }] };
const OLD = JSON.stringify({ apps: { web: { steps: [] } }, agent: { setup: { steps: [{ run: 'mise install' }] } } });
const at = '2026-12-09T14:02:00.000Z';
const STORED = { text: JSON.stringify(FILE), by: 'ana-dev', at };
const app = (id: string) => ({ id, inManifest: true, portal: false, knowledgePortal: true, knowledgePreviews: false });

const repo = (manifest: Partial<Repo['manifest']>) =>
  ({
    repo: 'acme/tienda',
    apps: [app('npm run api'), app('Tienda')],
    manifest: { own: null, stored: null, ref: 'origin/main', composeFiles: COMPOSE, ...manifest },
  }) as unknown as Repo;

let base: unknown;
let answer: { status: number; body: unknown };
const posts: Array<Record<string, unknown>> = [];
const sent = () => JSON.parse(String(posts.at(-1)!.appManifest)) as Record<string, unknown>;

beforeEach(() => {
  posts.length = 0;
  base = { previews: true, base: null };
  answer = { status: 200, body: { changed: 1 } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      const path = input instanceof Request ? input.url : String(input);
      if (init?.method !== 'POST' && path.endsWith('/base-data')) return json(200, base);
      if (init?.method !== 'POST') return json(200, { repos: [] });
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);

      return json(answer.status, answer.body);
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const fill = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });

describe('ManifestEditor', () => {
  it('writes a new one from the form, and shows what is missing only when saving', async () => {
    const { shell } = showPage(<ManifestEditor r={repo({})} />);

    fireEvent.click(button('Crear el manifiesto'));
    const before = screen.queryByText('Falta la URL.');
    fireEvent.click(button('Guardar'));
    const after = screen.queryByText('Falta la URL.');
    const [install, run] = screen.getAllByLabelText('Comando');
    fill(install!, 'npm install');
    fill(run!, 'npm run dev');
    fill(screen.getByLabelText('URL'), 'http://localhost:3000');
    fireEvent.click(button('Guardar'));

    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Guardado. La próxima preview lo usa.'));
    expect(before).toBeNull();
    expect(after).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(sent()).toEqual({
      compose: { file: 'docker-compose.dev.yml' },
      install: [{ run: 'npm install' }],
      apps: [{ run: 'npm run dev', url: 'http://localhost:3000' }],
    });
  });

  it('has no services to ask about in a repository without a compose', () => {
    showPage(<ManifestEditor r={repo({ composeFiles: {} })} />);

    fireEvent.click(button('Crear el manifiesto'));

    expect(screen.queryByText('Compose')).toBeNull();
    expect(screen.queryByLabelText('Carga datos')).toBeNull();
  });

  it('runs a command along with the one before, and takes the services and their data out', async () => {
    showPage(<ManifestEditor r={repo({ stored: STORED })} />);

    fireEvent.click(screen.getAllByLabelText('En paralelo con el anterior')[2]!);
    fireEvent.change(screen.getByLabelText('Archivo'), { target: { value: 'sin-servicios' } });
    fireEvent.click(button('Guardar'));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(sent()).toEqual({
      install: FILE.install,
      commands: [
        { run: 'npm run migrate', group: 'grupo-1' },
        { run: 'npm run seed', group: 'grupo-1' },
      ],
      apps: FILE.apps,
    });
  });

  it('starts with the services that have a profile unticked, and does not add them by unticking another (#1636)', async () => {
    const found = ['db', 'cache', 'mail'].map((name) => ({ name, image: name, check: null, ...(name === 'mail' ? { profiles: ['tools'] } : {}) }));
    const file = { ...FILE, compose: { file: 'docker-compose.dev.yml' } };
    showPage(<ManifestEditor r={repo({ composeFiles: { 'docker-compose.dev.yml': found }, stored: { ...STORED, text: JSON.stringify(file) } })} />);
    const tick = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^${name}`) }) as HTMLInputElement;

    const before = ['db', 'cache', 'mail'].map((name) => tick(name).checked);
    fireEvent.click(tick('cache'));
    fireEvent.click(button('Guardar'));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(before).toEqual([true, true, false]);
    expect(sent().compose).toEqual({ file: 'docker-compose.dev.yml', services: [{ name: 'db' }] });
  });

  it('says where an app is and what it needs, and follows the change of a name', async () => {
    showPage(<ManifestEditor r={repo({ stored: STORED })} />);
    for (const name of ['npm run api', 'Tienda']) fireEvent.click(button(`Más de ${name}`));

    fireEvent.click(screen.getAllByRole('combobox', { name: /^Necesita/ })[1]!);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'npm run api' }));
    fill(screen.getAllByLabelText('Ruta')[1]!, 'apps/tienda');
    fill(screen.getAllByLabelText('Alias')[0]!, 'api');
    fireEvent.click(button('Guardar'));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(sent().apps).toEqual([
      { ...FILE.apps[0], alias: 'api' },
      { ...FILE.apps[1], path: 'apps/tienda', needs: ['api'] },
    ]);
  });

  it('keeps that one needs none, once its last one is taken out', async () => {
    const apps = [FILE.apps[0]!, { ...FILE.apps[1]!, needs: ['npm run api'] }];
    showPage(<ManifestEditor r={repo({ stored: { ...STORED, text: JSON.stringify({ ...FILE, apps }) } })} />);
    fireEvent.click(button('Más de Tienda'));

    fireEvent.click(within(document.querySelector<HTMLElement>('.multi')!).getByRole('button', { name: 'Quitar npm run api' }));
    fireEvent.click(button('Guardar'));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(sent().apps).toEqual([FILE.apps[0], { ...FILE.apps[1], needs: [] }]);
  });

  it('says where the JSON is broken, and does not save it nor go back to the form', () => {
    showPage(<ManifestEditor r={repo({ stored: STORED })} />);

    fireEvent.click(button('JSON'));
    fill(screen.getByLabelText('Manifiesto en JSON'), '{\n  "apps": [,]\n}');

    expect(screen.getByRole('alert').textContent).toBe('No es un JSON válido: hay un error en la línea 2.');
    expect((button('Guardar') as HTMLButtonElement).disabled).toBe(true);
    expect((button('Formulario') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button('Cancelar'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
  });

  it("only shows the repository's own, which is the one used", () => {
    showPage(<ManifestEditor r={repo({ own: JSON.stringify(FILE), stored: STORED })} />);

    expect(screen.getByText(/Para cambiarlo, se edita ahí/)).toBeTruthy();
    expect((screen.getAllByLabelText('URL')[0] as HTMLInputElement).matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Agregar aplicación' })).toBeNull();
  });

  it("asks to write again one of the format before this one, and keeps the agents' part", async () => {
    showPage(<ManifestEditor r={repo({ stored: { ...STORED, text: OLD } })} />);

    const told = screen.getByText(/El manifiesto guardado tiene el formato anterior/);
    fireEvent.click(button('Crear el manifiesto'));
    const [install, run] = screen.getAllByLabelText('Comando');
    fill(install!, 'npm install');
    fill(run!, 'npm run dev');
    fill(screen.getByLabelText('URL'), 'http://localhost:3000');
    fireEvent.click(button('Guardar'));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(told).toBeTruthy();
    expect(sent().agent).toEqual({ setup: { steps: [{ run: 'mise install' }] } });
  });

  it("sets an application's portal and bitácora without losing what isn't saved", async () => {
    const { shell } = showPage(<ManifestEditor r={repo({ stored: STORED })} />);
    fill(screen.getAllByLabelText('URL')[0]!, 'http://localhost:4100');

    fireEvent.click(button('Más de Tienda'));
    fireEvent.click(screen.getByRole('switch', { name: 'Tienda en Pedidos' }));

    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Guardado.'));
    expect(posts).toEqual([{ app: { id: 'Tienda', portal: true } }]);
    expect((screen.getAllByLabelText('URL')[0] as HTMLInputElement).value).toBe('http://localhost:4100');
  });

  it('keeps what was written when it does not save', async () => {
    const { shell } = showPage(<ManifestEditor r={repo({ stored: STORED })} />);
    answer = { status: 400, body: { error: 'El repositorio quedaría mal.' } };

    fill(screen.getAllByLabelText('URL')[0]!, 'http://localhost:4100');
    fireEvent.click(button('Guardar'));

    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('No se guardó. El repositorio quedaría mal.'));
    expect((screen.getAllByLabelText('URL')[0] as HTMLInputElement).value).toBe('http://localhost:4100');
  });

  it('goes back to an earlier version, but not to one of the format before this one', async () => {
    const good = { text: JSON.stringify({ apps: FILE.apps }), by: 'luis-dev', at: '2026-12-02T10:00:00.000Z', why: 'Ya no usa la base' };
    const old = { text: OLD, by: 'ronin', at: '2026-12-01T10:00:00.000Z' };
    showPage(<ManifestEditor r={repo({ stored: { ...STORED, history: [good, old] } })} />);

    fireEvent.click(screen.getByText('2 versiones anteriores'));
    const items = within(screen.getByText(/Ya no usa la base/).closest('ul')!).getAllByRole('listitem');
    const offered = items.map((item) => within(item).queryByRole('button', { name: 'Volver a esta versión' }) !== null);
    fireEvent.click(button('Volver a esta versión'));

    await waitFor(() => expect(posts).toEqual([{ appManifestRevert: good.at }]));
    expect(offered).toEqual([true, false]);
  });

  it('says what failed preparing the base, and that the previews keep the one there was', async () => {
    base = {
      previews: true,
      base: { status: 'failed', error: 'falló "npm run migrate"\n\nrelation exists', steps: [], by: 'ana', startedAt: at, copy: { sha: 'aaaaaaa1111', at } },
    };

    showPage(<ManifestEditor r={repo({ stored: STORED })} />);

    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('No se pudo preparar la base: falló "npm run migrate".');
    expect(status.textContent).toContain('Mientras tanto, las previews usan la anterior');
    expect(within(status).getByText('relation exists')).toBeTruthy();
    expect(button('Volver a intentar')).toBeTruthy();
  });

  it('says the previews are off, with nothing to prepare', async () => {
    base = { previews: false, base: null };

    showPage(<ManifestEditor r={repo({ stored: STORED })} />);

    expect(await screen.findByText(/Las previews están apagadas/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Preparar' })).toBeNull();
  });
});
