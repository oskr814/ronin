// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import type { Portal, PortalUser } from './model.js';
import { Settings } from './Settings.js';

// The role of an account that asks (#1467): always Pedidos (#1484).

const LAURA: PortalUser = {
  id: 'cuenta-1',
  name: 'Laura',
  email: 'persona@gmail.com',
  grants: [],
  disabled: false,
  hasPassword: true,
  createdBy: 'ana-dev',
};
let portal: Portal;
const calls: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  calls.length = 0;
  portal = { dailyLimit: 5, requestsInDashboard: true, apps: [], users: [LAURA] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Partial<PortalUser>;
        calls.push({ path, body });

        return json({ user: { ...LAURA, ...body } });
      }
      if (path === '/api/portal-admin') return json(portal);
      if (path === '/api/settings/users') return json({ people: [] });

      return json({ admin: true, valores: [], cuentas: [], workspaces: [] });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const show = () => {
  Object.assign(S.aj, { sec: 'usuarios', login: null, repo: null, cuenta: LAURA.id, f: null, integration: null, workspace: null });

  return showPage(<Settings />, { snap: testSnapshot({ portalAdmin: true }) });
};

describe('the role of an account that asks', () => {
  it('is Pedidos, with nothing to choose', async () => {
    show();

    expect(await screen.findByText('Pedidos', { selector: '.aj-pill' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Usuario' })).toBeNull();
  });

  it('says it does not enter yet without an application', async () => {
    show();

    expect(await screen.findByText(/cuando tenga al menos una aplicación/)).toBeTruthy();
  });

  it('says nobody enters with the setting off', async () => {
    portal.requestsInDashboard = false;

    show();

    expect(await screen.findByText(/Pedidos en el tablero está apagado/)).toBeTruthy();
  });
});
