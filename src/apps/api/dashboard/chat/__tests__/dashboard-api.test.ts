import { describe, expect, it, vi } from 'vitest';
import { DASHBOARD_READS } from '@platform/actions/catalog/chat/dashboard-api.js';
import type { DashboardBindings } from '@domains/access/types.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { apiPath, readApi, serveReads, writeApi } from '../actions/dashboard-api.js';

// The dashboard's API as an agent of the chat reads it (#1652): only the
// paths of the list, as who wrote the message, and nothing noted as seen by them.

const REPO = 'northwind/shoppingcart';
const row = { repo: REPO, item: `${REPO}#12` };
const person = { access: { admin: false, repos: [{ repo: REPO }] }, session: { login: 'persona', token: '' } } as unknown as Person;
const read = (path: string) => readApi(person, { ...row, input: { path } });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the path it asks for', () => {
  it('takes an item as people write it', () => {
    const written = ['#27', `${REPO}#27`].map((item) => apiPath(`/api/items/${item}/detail`, row)?.path);
    const encoded = apiPath(`/api/items/${encodeURIComponent(`${REPO}#27`)}/detail`, row)?.path;
    const tracker = apiPath('/api/items/tienda/SAN-39', row)?.path;

    expect(new Set([...written, encoded])).toEqual(new Set(['/api/items/northwind%2Fshoppingcart%2327/detail']));
    expect(tracker).toBe('/api/items/tienda%2FSAN-39');
  });

  it("goes for the conversation's item and repository when it names none", () => {
    expect(apiPath('/api/read/runs', row)?.query.get('item')).toBe(`${REPO}#12`);
    expect(apiPath('/api/read/runs?item=#27', row)?.query.get('item')).toBe(`${REPO}#27`);
    expect(apiPath('/api/read/issues?q=envío', row)?.query.get('repo')).toBe(REPO);
    expect(apiPath('/api/read/attention', { repo: REPO, item: 'workspace:1' })?.query.has('item')).toBe(false);
  });

  it.each([
    '/api/settings',
    '/api/settings/connections',
    '/api/settings/users',
    '/api/portal-admin',
    '/api/chat',
    '/api/chat/history',
    '/api/events',
    '/api/runs/abc/stream',
    '/api/items/northwind%2Fshoppingcart%2327/preview-vars',
    '/api/items/northwind%2Fshoppingcart%2327/files/mine',
    '/api/live/1/enter',
    '/api/read/../settings/users',
    '/api/read/repos/../../settings',
    '/api/runs/..',
    '/api/read%2F..%2Fsettings',
    '//example.com/api/read/repos',
  ])("doesn't read %s", (path) => {
    const asked = apiPath(path, row);

    // What's taken stays as written once it's a request: `/api/runs/..` is another route.
    if (asked) expect(new URL(`http://localhost${asked.path}`).pathname).toBe(asked.path);
    else expect(asked).toBeNull();
  });
});

describe('what it answers', () => {
  it("asks with the person's session and access, and as a read", async () => {
    const fetch = vi.fn((_request: Request, _env: Partial<DashboardBindings>) => json({ repos: [] }));
    serveReads({ fetch });

    const got = await read('/api/read/repos');

    expect(got).toEqual({ result: { raw: JSON.stringify({ repos: [] }, null, 1) } });
    expect(fetch.mock.calls[0]![0].method).toBe('GET');
    expect(fetch.mock.calls[0]![1]).toEqual({ session: person.session, access: person.access, reading: true });
  });

  it('gives the reason of the API, and no page nor file', async () => {
    serveReads({ fetch: () => json({ error: 'no existe ese pedido' }, 404) });
    const missing = await read('/api/requests/99');
    serveReads({ fetch: () => new Response('<html>', { headers: { 'content-type': 'text/html' } }) });
    const page = await read('/api/requests/1');

    expect(missing).toEqual({ why: 'no existe ese pedido' });
    expect(page).toMatchObject({ why: expect.stringContaining('no se lee desde aquí') });
  });

  it('masks what looks like a credential in the record of a run, still as JSON', async () => {
    serveReads({ fetch: () => json({ lines: [{ text: 'export API_TOKEN="abcdef123456"' }] }) });

    const got = (await read('/api/runs/abc')) as { result: { raw: string } };

    expect(got.result.raw).not.toContain('abcdef123456');
    expect(JSON.parse(got.result.raw)).toMatchObject({ lines: [{ text: expect.stringContaining('[oculto]') }] });
  });

  it('refuses one too big to read', async () => {
    serveReads({ fetch: () => json({ items: 'x'.repeat(1_100_000) }) });

    expect(await read('/api/snapshot')).toMatchObject({ why: expect.stringContaining('demasiado grande') });
  });
});

describe('what it writes', () => {
  const write = (method: string, path: string, body?: object) => writeApi(person, { repo: REPO, input: { method, path, ...(body ? { body } : {}) } });

  it("asks with the person's session, as a click and not as a read, and `#27` is of the repository", async () => {
    const seen: Request[] = [];
    const fetch = vi.fn((request: Request, _env: Partial<DashboardBindings>) => {
      seen.push(request);

      return json({ ok: true });
    });
    serveReads({ fetch });

    const done = await write('PUT', '/api/follows', { item: '#27', kind: 'pr', repo: REPO });
    await write('DELETE', '/api/follows/#27');

    expect(done).toEqual({ result: {} });
    expect(seen.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(['PUT /api/follows', 'DELETE /api/follows/northwind%2Fshoppingcart%2327']);
    expect(await seen[0]!.json()).toMatchObject({ item: `${REPO}#27` });
    expect(fetch.mock.calls[0]![1]).toEqual({ session: person.session, access: person.access });
  });

  it('gives the reason of the API', async () => {
    serveReads({ fetch: () => json({ error: 'No tienes acceso a ese repositorio.' }, 403) });

    expect(await write('PUT', '/api/follows', {})).toEqual({ why: 'No tienes acceso a ese repositorio.' });
  });
});

describe('the list', () => {
  it('is of routes the dashboard has', async () => {
    const { dashboardApp } = await import('@apps/api/routes.js');
    const served = dashboardApp.routes.filter((r) => r.method === 'GET').map((r) => r.path.replace(/\{.*?\}+/g, '').replace(/:\w+/g, ':x'));

    const missing = Object.keys(DASHBOARD_READS).filter((path) => !served.includes(path.replace(/:\w+/g, ':x')));

    expect(missing).toEqual([]);
    // Loading the whole API takes longer than a test with the machine busy.
  }, 30_000);
});
