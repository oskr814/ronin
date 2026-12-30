// @vitest-environment jsdom
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { ajSections } from '@apps/dashboard/src/shell/sidebar/AjNav.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Settings } from './Settings.js';

// Ajustes for one person on their own machine (#617): nothing of a team's,
// and what's missing is only what they need.

const PERSONAL = { preset: 'personal', people: 'one', ownAccount: true, takes: 'delegated', webhooks: false, probe: true, previews: 'local' };
const TEAM = { preset: 'team', people: 'many', ownAccount: false, takes: 'everything', webhooks: true, probe: true, previews: 'tailnet' };
const PAGE = {
  me: { login: 'ana-dev', admin: true },
  perfil: { name: 'Ana Dev' },
  notificaciones: [{ repo: 'acme/web', events: [], chosen: false }],
  linear: [],
  jira: [],
  valores: [
    ...['portal.dailyLimit', 'tick.concurrency'].map((key) => ({ key, type: 'int', value: 3, source: 'defecto', base: 3, min: 0, max: 100 })),
    { key: 'autoMerge.personal', type: 'bool', value: false, source: 'defecto', base: false },
  ],
  fixed: { previewPortRange: '20000-20009', runnerId: 'runner-1', githubLogin: 'ana-dev' },
  portal: { url: '' },
  dashboard: { url: 'http://ronin.localhost:3940' },
};
const WORKSPACE = { slug: 'mios', name: 'Mis proyectos', repos: ['acme/web'], agents: [], ready: true, missing: [], aliases: [], worked: false };

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://x').pathname;
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (path === '/api/settings') return json(PAGE);
    if (path === '/api/settings/my-accounts') return json({ cuentas: [] });
    if (path === '/api/settings/workspaces') return json({ db: true, workspaces: [WORKSPACE], agents: [], reposDir: '/repos' });
    if (path === '/api/settings/connections') return json({ webhookSecret: false, connectionsKey: true, sessions: { dashboard: true, portal: false } });

    return json({});
  });
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const show = (sec: string, install: unknown, workspace: string | null = null) => {
  Object.assign(S.aj, { sec, login: null, repo: null, cuenta: null, f: null, integration: null, workspace });
  const snap = testSnapshot({ repos: ['acme/web'], install: install as Snapshot['install'] });

  return showPage(<Settings />, { snap });
};
const text = () => document.querySelector('.aj-col')!.textContent!;

describe('Ajustes in personal mode', () => {
  it("lists neither the team's sections nor the ones it has no use for", () => {
    show('perfil', PERSONAL);
    const one = ajSections();
    cleanup();
    show('perfil', TEAM);
    const team = ajSections();

    expect(team.filter((sec) => !one.includes(sec))).toEqual(['notificaciones', 'usuarios']);
  });

  it('says in Perfil that approving works without another token, and nothing of a mail', async () => {
    show('perfil', PERSONAL);

    expect(await screen.findByText(/^Opcional\. Sin conectar, se aprueba/)).toBeTruthy();
    expect(text()).not.toMatch(/administrador, en Usuarios|Sin correo/);
  });

  it('has no portal in General, and says what a tick is', async () => {
    show('general', PERSONAL);

    expect(await screen.findByRole('heading', { name: 'Tick' })).toBeTruthy();
    expect(text()).toContain('La pasada que revisa los repositorios');
    expect(text()).not.toMatch(/portal/i);
  });

  it('names the file and the variables this installation has', async () => {
    show('general', PERSONAL);
    await screen.findByText('RONIN_PORT');
    const one = text();
    cleanup();
    show('general', TEAM);
    await screen.findByText('DASHBOARD_URL');
    const team = text();

    expect(one).toMatch(/\.env\.personalRONIN_PORT· se cambia en esta máquina.*\.env\.personalRONIN_OWNER_LOGIN/);
    expect(one).not.toMatch(/RUNNER_ID|el servidor/);
    expect(team).toMatch(/\.envDASHBOARD_URL· se cambia en el servidor.*\.envRUNNER_ID/);
  });

  it('misses neither the webhooks nor the portal in Instalación, which a team does', async () => {
    show('instalacion', PERSONAL);
    await screen.findByText('Firma del tablero');
    const one = text();
    cleanup();
    show('instalacion', TEAM);
    await screen.findByText('Firma del tablero');
    const team = text();

    expect(one).not.toMatch(/webhooks|portal|Gmail|Falta/);
    expect(team).toMatch(/Secreto de los webhooks.*Firma del portal/);
  });

  it('says that the previews open on this machine', async () => {
    show('previews', PERSONAL);

    expect(await screen.findByText(/levanta en esta máquina/)).toBeTruthy();
    expect(text()).not.toMatch(/tailnet|Tailscale/);
  });

  it("has neither Acceso nor Runners in a workspace's tabs", async () => {
    show('workspaces', PERSONAL, 'mios');

    await waitFor(() => expect(document.querySelector('[data-ajwstab]')).not.toBeNull());
    expect([...document.querySelectorAll('[data-ajwstab]')].map((b) => b.textContent)).toEqual(['General', 'Agente y modelos', 'Skills', 'Autonomía']);
  });

  it('has auto-merge among what is experimental, off, and only for one person', async () => {
    // Act
    show('general', PERSONAL);
    const auto = await screen.findByRole('switch', { name: 'Auto-merge' });
    const [checked, section] = [auto.getAttribute('aria-checked'), auto.closest('section')?.querySelector('h2')?.textContent];
    cleanup();
    show('general', TEAM);
    await screen.findByRole('heading', { name: 'Experimental' });

    // Assert
    expect([checked, section]).toEqual(['false', 'Experimental']);
    expect(screen.queryByRole('switch', { name: 'Auto-merge' })).toBeNull();
  });
});
