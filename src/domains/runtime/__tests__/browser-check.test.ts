import { describe, expect, it, vi } from 'vitest';

vi.mock('@platform/host/host.js', () => ({ host: vi.fn() }));
vi.mock('@platform/config/config.js', () => ({ config: {} }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: vi.fn() }));

const { onlyHere, resolverRules, Watcher } = await import('../browser-check.js');

const WEB = 'http://preview.localhost:20000';
const API = 'http://preview.localhost:20001';
const request = (method: string, url: string, over: { type?: string; error?: string } = {}) =>
  ({ method: () => method, url: () => url, resourceType: () => over.type ?? 'fetch', failure: () => (over.error ? { errorText: over.error } : null) }) as never;
const response = (method: string, url: string, status: number, type?: string) =>
  ({ status: () => status, request: () => request(method, url, type ? { type } : {}) }) as never;
const watcher = () => new Watcher(new Set([WEB, API]));

describe('resolverRules', () => {
  it("leads the app's public addresses to its ports, before closing this machine", () => {
    const rules = resolverRules([{ from: 'preview.localhost:20000', to: 36295 }]).split(', ');

    expect(rules[0]).toBe('MAP preview.localhost:20000 127.0.0.1:36295');
    expect(rules.slice(1)).toEqual(
      expect.arrayContaining([
        'MAP localhost ~NOTFOUND',
        'MAP 172.16.* ~NOTFOUND',
        'MAP 172.31.* ~NOTFOUND',
        'MAP *.localhost ~NOTFOUND',
        'MAP 127.* ~NOTFOUND',
      ]),
    );
  });
});

describe('onlyHere', () => {
  it('tells the addresses only this machine, its network or its containers reach', () => {
    const here = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0', 'api', 'x.localhost', '10.0.0.4', '172.18.0.1', '192.168.1.5'];
    const anywhere = ['cdn.example.com', '93.184.216.34', '172.32.0.1', '10.example.com'];

    expect(here.filter((name) => !onlyHere(name))).toEqual([]);
    expect(anywhere.filter(onlyHere)).toEqual([]);
  });
});

describe('Watcher', () => {
  it("finds a call to the port of a developer's machine, without its query", () => {
    const w = watcher();

    w.request(request('POST', 'http://localhost:5001/api/login?token=abc'));

    expect(w.findings.unreachable).toEqual(['POST http://localhost:5001/api/login']);
  });

  it('tells a part of the page that fails from a call the app answers with an error', () => {
    const w = watcher();

    w.response(response('GET', `${WEB}/src/main.tsx`, 500, 'script'));
    w.response(response('GET', `${API}/orders`, 500));
    w.failure(request('GET', `${API}/users`, { error: 'net::ERR_CONNECTION_REFUSED' }));

    expect(w.findings.failed).toEqual([`GET ${WEB}/src/main.tsx (500)`, `GET ${API}/users (net::ERR_CONNECTION_REFUSED)`]);
    expect(w.findings.serverErrors).toEqual([`GET ${API}/orders (500)`]);
  });

  it('leaves out other sites, what the page cancels, and a 4xx', () => {
    const w = watcher();

    w.failure(request('GET', 'https://cdn.example.com/font.woff2', { error: 'net::ERR_FAILED' }));
    w.failure(request('GET', `${API}/me`, { error: 'net::ERR_ABORTED' }));
    w.response(response('GET', `${API}/me`, 401));

    expect(w.findings).toEqual({ unreachable: [], failed: [], serverErrors: [], pageErrors: [] });
  });
});
