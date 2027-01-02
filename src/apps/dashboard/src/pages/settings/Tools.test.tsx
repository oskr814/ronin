// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Settings } from './Settings.js';

// A workspace's Herramientas (#1670), with invented data.

const SHOP = 'northwind/shoppingcart';
const OFFICE = 'northwind/backoffice';
const SENTRY = {
  id: 't1',
  kind: 'sentry',
  slug: 'sentry',
  name: 'Sentry',
  url: 'https://sentry.example.com',
  auth: { type: 'bearer' },
  purpose: null,
  paths: [],
  access: 'repos',
  state: 'ok',
  since: null,
  by: 'ana-dev',
  repos: [{ repo: SHOP, resource: 'northwind/web' }],
  uses: [{ at: new Date().toISOString(), repo: SHOP, login: 'ana-dev', item: null, path: '/issues', error: null }],
};

let tools: unknown[] = [];
let refuse: string | null = null;
const calls: Array<{ path: string; body: unknown }> = [];
const BASE = '/api/settings/workspaces/default/tools';

beforeEach(() => {
  calls.length = 0;
  tools = [SENTRY];
  refuse = null;
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (init?.method === 'POST') calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (path.startsWith(BASE) && init?.method === 'POST') {
        if (refuse) return json({ error: refuse }, 409);

        return json({ id: 't1', slug: 'sentry', options: ['northwind/pagos', 'northwind/web'] });
      }
      if (path === BASE) return json({ repos: [OFFICE, SHOP], tools });
      if (path === '/api/programs') return json({ programs: [] });
      if (path === '/api/settings') return json({ me: { login: 'ana-dev', admin: true }, perfil: {}, notificaciones: [], linear: [], valores: [], fixed: {} });
      if (path === '/api/settings/workspaces')
        return json({
          db: true,
          workspaces: [{ slug: 'default', name: 'Northwind', repos: [OFFICE, SHOP], agents: [], issues: null, code: null, ready: true, missing: [] }],
        });

      return json({ db: true, ready: true, missing: [] });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const show = (integration: string) => {
  Object.assign(S.aj, { sec: 'workspaces', login: null, repo: null, cuenta: null, f: null, integration, workspace: 'default' });

  return showPage(<Settings />, { snap: testSnapshot({ repos: [SHOP, OFFICE] }) }).shell;
};
const sent = (path: string) => calls.filter((c) => c.path === `${BASE}${path}`).map((c) => c.body);

describe('Ajustes → a workspace → Herramientas (#1670)', () => {
  it('lists the connected ones with their state, and the others to add', async () => {
    tools = [SENTRY, { ...SENTRY, id: 't2', slug: 'logs', kind: 'api', name: 'Logs', access: 'workspace', state: 'refused', repos: [] }];
    const shell = show('herramientas');

    const connected = (await screen.findByRole('heading', { name: 'Conectadas' })).parentElement!;
    fireEvent.click(document.querySelector('[data-tool="jenkins"]')!);

    expect(
      within(connected)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Sentryshoppingcart● Conectada', 'LogsTodo el workspace○ Sin acceso']);
    expect([...document.querySelectorAll('.int-cards [data-tool]')].map((a) => a.getAttribute('data-tool'))).toEqual([
      'sonarqube',
      'grafana',
      'tsuga',
      'jenkins',
      'otra',
    ]);
    expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'default/herramientas/jenkins');
  });

  it('connects one with what is typed, and goes on to its page', async () => {
    tools = [];
    const shell = show('herramientas/jenkins');
    const button = await screen.findByRole('button', { name: 'Conectar' });
    const before = (button as HTMLButtonElement).disabled;
    fireEvent.change(screen.getByLabelText(/^URL/), { target: { value: 'https://jenkins.example.com' } });
    fireEvent.change(screen.getByLabelText(/^Usuario/), { target: { value: 'lectura' } });
    fireEvent.change(screen.getByLabelText(/^API token/), { target: { value: 'secreto' } });

    fireEvent.click(button);

    await waitFor(() => expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'default/herramientas/sentry'));
    expect(before).toBe(true);
    expect(sent('')).toEqual([{ kind: 'jenkins', url: 'https://jenkins.example.com', credential: 'secreto', user: 'lectura' }]);
  });

  it('says why it could not be connected, and keeps what was typed', async () => {
    tools = [];
    refuse = 'No acepta la credencial. Hay que revisarla y volver a intentarlo.';
    show('herramientas/sentry');
    const token = await screen.findByLabelText(/^Token/);
    fireEvent.change(token, { target: { value: 'vencido' } });

    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));

    expect((await screen.findByRole('alert')).textContent).toBe(refuse);
    expect((token as HTMLInputElement).value).toBe('vencido');
  });

  it('gives each repository its project, of those the tool has', async () => {
    show('herramientas/sentry');
    await screen.findByText('Responde. Ve 2 proyectos.');

    fireEvent.change(screen.getByLabelText(`El proyecto de ${OFFICE}`), { target: { value: 'northwind/pagos' } });

    await waitFor(() =>
      expect(sent('/t1/repos')).toEqual([
        {
          repos: [
            { repo: SHOP, resource: 'northwind/web' },
            { repo: OFFICE, resource: 'northwind/pagos' },
          ],
        },
      ]),
    );
    expect(screen.getByText('ana-dev, en el chat')).toBeTruthy();
  });

  it('says who may ask it, and changes it', async () => {
    tools = [{ ...SENTRY, access: 'workspace' }];
    show('herramientas/sentry');
    const open = (await screen.findByRole('button', { name: 'Todo el workspace' })).getAttribute('aria-pressed');
    const first = screen.getByText(/mira primero el agente/);

    fireEvent.click(screen.getByRole('button', { name: 'Según sus repositorios' }));

    await waitFor(() => expect(sent('/t1/access')).toEqual([{ access: 'repos' }]));
    expect([open, Boolean(first)]).toEqual(['true', true]);
  });

  it('offers another credential right there when the one it has was turned down', async () => {
    tools = [{ ...SENTRY, state: 'refused' }];
    show('herramientas/sentry');
    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar la credencial' }));
    fireEvent.change(screen.getByLabelText(/^Token/), { target: { value: 'nuevo' } });

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(sent('/t1')).toEqual([{ kind: 'sentry', url: 'https://sentry.example.com', credential: 'nuevo' }]));
  });

  it('asks nothing of one that is paused, and takes it out from Acciones', async () => {
    tools = [{ ...SENTRY, state: 'paused', since: new Date().toISOString() }];
    const shell = show('herramientas/sentry');
    fireEvent.click(await screen.findByRole('button', { name: 'Acciones' }));

    fireEvent.click(screen.getByRole('menuitem', { name: 'Quitar' }));

    await waitFor(() => expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'default/herramientas'));
    expect([sent('/t1/check'), sent('/t1/remove').length]).toEqual([[], 1]);
  });
});
