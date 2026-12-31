import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthConfig } from './auth.js';
import { consumeLoginLink, issueLoginLink, tailnetLink, type PersonalAuth } from './local-login.js';
import { memorySessionStore } from './sessions.js';
import { createTailnetHandler } from './tailnet.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// Ajustes, the team and the connected accounts are in the database (#831).
useTestDb(['person_accounts', 'identity_accounts', 'users', 'settings']);

vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'contoso/contoso' }] }));
vi.mock('@apps/api/dashboard/items/github.js', () => ({ repoGithub: async () => undefined }));

// Entering the dashboard in personal mode (#503): the dev's machine, a link
// of one use, the dev's own token.
describe('the dashboard in personal mode', () => {
  let server: Server;
  let base: string;
  let auth: AuthConfig;
  let personal: PersonalAuth;
  const sessions = memorySessionStore();
  const access = vi.fn(async (_session: { login: string; token: string }) => ({
    admin: true,
    repos: [{ repo: 'contoso/contoso', role: 'admin' as const }],
  }));

  beforeAll(async () => {
    const web = mkdtempSync(join(tmpdir(), 'ronin-web-'));
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>ronin</title>');
    const dataDir = mkdtempSync(join(tmpdir(), 'ronin-local-login-'));
    mkdirSync(dataDir, { recursive: true });
    personal = { login: 'Ana', token: () => 'gho_del_dev', dataDir };

    let handle: ReturnType<typeof createTailnetHandler> = async () => {};
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
    auth = {
      url: `http://ronin.localhost:${port}`,
      sessionSecret: 's'.repeat(64),
      admins: ['ana'],
      allowedUsers: [],
      sessionDays: 7,
    };
    handle = createTailnetHandler(auth, { webRoot: web, access, sessions, personal });
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  beforeEach(() => access.mockClear());

  // The link as the browser opens it, on the address it came in on.
  const open = async (link: string) => fetch(`${base}${new URL(link).pathname}${new URL(link).search}`, { redirect: 'manual' });
  const sessionOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .find((c) => c.startsWith('ronin_session='))!
      .split(';')[0];

  it('opens a session with the dev login and token through the link ronin prints', async () => {
    const link = await issueLoginLink(auth, personal);

    const entered = await open(link);
    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie: sessionOf(entered) } });
    await fetch(`${base}/api/items`, { headers: { cookie: sessionOf(entered) } });

    expect(link).toMatch(new RegExp(`^${auth.url}/api/auth/local\\?code=`));
    expect(entered.status).toBe(302);
    expect(await me.json()).toEqual({ login: 'ana' });
    expect(access).toHaveBeenCalledWith(expect.objectContaining({ login: 'ana', token: 'gho_del_dev' }));
  });

  it('lets the link in only once', async () => {
    const link = await issueLoginLink(auth, personal);
    await open(link);

    const again = await open(link);

    expect(again.status).toBe(403);
    expect(again.headers.getSetCookie()).toEqual([]);
  });

  it('takes only the last link, within ten minutes', async () => {
    const now = Date.now();
    const old = new URL(await issueLoginLink(auth, personal, now)).searchParams.get('code')!;
    const last = new URL(await issueLoginLink(auth, personal, now)).searchParams.get('code')!;

    const replaced = await consumeLoginLink(personal, old, now);
    const late = await consumeLoginLink(personal, last, now + 11 * 60 * 1000);

    expect([replaced, late]).toEqual([false, false]);
  });

  it('says how to enter instead of sending to GitHub', async () => {
    const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });

    expect(login.status).toBe(401);
    expect(await login.text()).toContain('scripts/local.sh open');
  });

  it('tells the page, without a session, that it is entered by a link', async () => {
    const me = await fetch(`${base}/api/auth/me`);
    const snapshot = await fetch(`${base}/api/snapshot`);

    expect([me.status, snapshot.status]).toEqual([401, 401]);
    expect([await me.json(), await snapshot.json()]).toEqual([
      { error: 'sin sesión', entry: 'link' },
      { error: 'sin sesión', entry: 'link' },
    ]);
  });

  it('refuses a request that comes in with another host, as a rebound name would', async () => {
    const port = new URL(base).port;

    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/auth/me', headers: { host: `ataque.example:${port}` } }, (res) =>
        resolve(res.statusCode ?? 0),
      );
      req.on('error', reject);
      req.end();
    });

    expect(status).toBe(403);
  });

  it('refuses a change asked from another page, even with the session', async () => {
    const entered = await open(await issueLoginLink(auth, personal));

    const logout = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: sessionOf(entered), origin: 'http://ataque.example' } });

    expect(logout.status).toBe(403);
  });

  it('leaving ends the session but never touches the dev token', async () => {
    const entered = await open(await issueLoginLink(auth, personal));
    const cookie = sessionOf(entered);

    const left = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie, origin: base } });
    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } });

    expect(left.status).toBe(204);
    expect(me.status).toBe(401);
  });

  // `tailscale serve` hands over the request with the Host the browser asked for.
  describe('published on the tailnet', () => {
    const TAILNET = 'https://mac.ejemplo.ts.net:8443';

    beforeEach(() => void (auth.tailnetUrl = TAILNET));
    afterEach(() => void delete auth.tailnetUrl);

    const ask = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
      new Promise<{ status: number; cookies: string[] }>((resolve, reject) => {
        const { hostname: host, port } = new URL(base);
        const req = request({ host, port, path, method, headers: { host: new URL(TAILNET).host, ...headers } }, (res) => {
          res.resume();
          resolve({ status: res.statusCode ?? 0, cookies: res.headers['set-cookie'] ?? [] });
        });
        req.on('error', reject);
        req.end();
      });
    const enter = async () => {
      const link = new URL(tailnetLink(auth, await issueLoginLink(auth, personal))!);

      return ask(`${link.pathname}${link.search}`);
    };

    it('enters there with the same link, and a cookie that only goes over https', async () => {
      const entered = await enter();
      const cookie = entered.cookies[0].split(';')[0];
      const me = await ask('/api/auth/me', { cookie });

      expect(entered.status).toBe(302);
      expect(entered.cookies[0]).toMatch(/^__Host-ronin_session=.*; Secure;/);
      expect(me.status).toBe(200);
    });

    it('takes a change from its own page, and from no other', async () => {
      const cookie = (await enter()).cookies[0].split(';')[0];
      const logout = (origin: string) => ask('/api/auth/logout', { cookie, origin }, 'POST');

      const others = [await logout('https://ataque.example'), await logout(auth.url), await logout('http://mac.ejemplo.ts.net:8443')];
      const own = await logout(TAILNET);

      expect(others.map((res) => res.status)).toEqual([403, 403, 403]);
      expect(own.status).toBe(204);
    });

    it('still enters on this machine, with its own cookie', async () => {
      const entered = await open(await issueLoginLink(auth, personal));

      expect(sessionOf(entered)).toMatch(/^ronin_session=/);
    });

    it('is refused once it is taken out', async () => {
      delete auth.tailnetUrl;

      const me = await ask('/api/auth/me');

      expect(me.status).toBe(403);
    });
  });
});
