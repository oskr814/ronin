// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Settings } from './Settings.js';

// Ajustes → Notificaciones, the browser's (#1197).

const PAGE = {
  me: { login: 'ana-dev', admin: false },
  perfil: { name: 'Ana Dev', email: 'persona@gmail.com' },
  notificaciones: [{ repo: 'acme/web', events: [], chosen: true }],
  linear: [],
  jira: [],
  valores: [],
  fixed: { previewPortRange: '20000-20009', runnerId: 'runner-1', githubLogin: 'ana-dev' },
  dashboard: { url: 'http://ronin.localhost:3940' },
};
const KEY = 'BPkx';
let view: { key: string; kinds: Record<string, boolean>; detail: boolean; devices: Array<{ id: string; name: string; toldAt: string | null }> };
let calls: Array<{ method: string; path: string; body: unknown }>;
const unsubscribe = vi.fn(async () => true);
const SUBSCRIPTION = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  options: { applicationServerKey: null },
  unsubscribe,
  toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } }),
};

function browser(permission: NotificationPermission, answer: NotificationPermission = 'granted') {
  const registration = { pushManager: { getSubscription: async () => null, subscribe: async () => SUBSCRIPTION } };
  const Notification = Object.assign(function () {}, {
    permission,
    requestPermission: vi.fn(async () => {
      Notification.permission = answer;

      return answer;
    }),
  });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', function () {});
  vi.stubGlobal('Notification', Notification);
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn(async () => registration), ready: Promise.resolve(registration), getRegistration: async () => registration },
  });

  return Notification;
}

beforeEach(() => {
  localStorage.clear();
  calls = [];
  view = { key: KEY, kinds: { block: true, review: true, urgent: true, answer: true, preview: false }, detail: true, devices: [] };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://x').pathname;
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (method !== 'GET') calls.push({ method, path, body });
    if (path === '/api/settings') return json(PAGE);
    if (path === '/api/notices/devices') {
      view = { ...view, devices: [{ id: 'd1', name: 'Chrome en Linux', toldAt: null }] };

      return json({ id: 'd1', notices: view });
    }
    if (path === '/api/notices' && method === 'PATCH') {
      view = { ...view, kinds: { ...view.kinds, [String(body!.kind)]: Boolean(body!.on) } };
    }
    if (path.startsWith('/api/notices/devices/') && method === 'DELETE') view = { ...view, devices: [] };

    return json(path.startsWith('/api/notices') ? view : {});
  });
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

const show = (people = 'many') => {
  Object.assign(S.aj, { sec: 'notificaciones', login: null, repo: null, cuenta: null, f: null, integration: null, workspace: null });
  const install = { preset: 'team', people, ownAccount: false, takes: 'everything', probe: true, previews: 'tailnet' };

  return showPage(<Settings />, { snap: testSnapshot({ me: 'ana-dev', repos: ['acme/web'], install: install as never }) });
};
const devices = async () => within((await screen.findByText('Dispositivos')).closest('section')!);

describe('Ajustes → Notificaciones', () => {
  it('turns them on in this browser from the button, and off again', async () => {
    // Arrange
    const notification = browser('default');
    show();

    // Act
    const asked = notification.requestPermission.mock.calls.length;
    fireEvent.click(await screen.findByRole('button', { name: 'Activar' }));
    await screen.findByRole('button', { name: 'Probar' });
    const registered = calls.at(-1);
    fireEvent.click((await devices()).getByRole('button', { name: 'Quitar' }));
    await screen.findByRole('button', { name: 'Activar' });

    // Assert
    expect(asked).toBe(0);
    expect(registered).toMatchObject({
      method: 'POST',
      path: '/api/notices/devices',
      body: { endpoint: SUBSCRIPTION.endpoint, keys: { p256dh: 'p', auth: 'a' } },
    });
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/notices/devices/d1' });
    expect(localStorage.getItem('ronin-notices')).toBeNull();
  });

  it('registers nothing when the person says no, and then says how to allow them', async () => {
    browser('default', 'denied');
    show();

    fireEvent.click(await screen.findByRole('button', { name: 'Activar' }));

    expect(await screen.findByText('Bloqueados en este navegador')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('on an iPhone, says the steps to have them', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1');
    vi.stubGlobal('isSecureContext', true);

    show();

    expect(await screen.findByText('Falta agregar el tablero a la pantalla de inicio')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activar' })).toBeNull();
    vi.restoreAllMocks();
  });

  it('changes what each one tells, and keeps the emails below', async () => {
    browser('default');
    show();

    fireEvent.click(await screen.findByRole('switch', { name: 'Una preview lista, o que falló' }));

    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', path: '/api/notices', body: { kind: 'preview', on: true } }]));
    expect(screen.getByText('Por correo')).toBeTruthy();
  });

  it('with one person, only the browser: there is no mail', async () => {
    browser('default');
    show('one');

    expect(await screen.findByRole('button', { name: 'Activar' })).toBeTruthy();
    expect(screen.queryByText('Por correo')).toBeNull();
  });
});
