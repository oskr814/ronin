import { describe, expect, it } from 'vitest';
import { readablePath, readApi } from './api.js';
import { jenkins } from './jenkins.js';
import { askedPath } from './kind.js';
import { sentry } from './sentry.js';

// What may be read of each tool (#1670), and that it stays in the repository's resource.

const SHOP = 'northwind/shoppingcart-web';
const ofSentry = (path: string) => sentry.read(SHOP, askedPath(path));
const ofJenkins = (path: string) => jenkins.read('tienda/main', askedPath(path));
const plain = (path: string) => decodeURIComponent(path);

describe('Sentry', () => {
  it('reads the errors of its project, and the releases', () => {
    expect(ofSentry('/issues?query=is:unresolved&limit=5').path).toBe('/api/0/projects/northwind/shoppingcart-web/issues/?query=is%3Aunresolved&limit=5');
    expect(ofSentry('/releases/2.4.0%2B3/commits').path).toBe('/api/0/projects/northwind/shoppingcart-web/releases/2.4.0%2B3/commits/');
  });

  it("checks that an error asked by its number is the project's", () => {
    const { path, only } = ofSentry('/issues/42/events/latest');

    expect(path).toBe('/api/0/organizations/northwind/issues/42/events/latest/');
    expect(only!.path).toBe('/api/0/organizations/northwind/issues/42/');
    expect(only!.passes({ project: { slug: 'shoppingcart-web' } })).toBe(true);
    expect(only!.passes({ project: { slug: 'pagos' } })).toBe(false);
    expect(only!.passes({})).toBe(false);
  });

  it.each(['/projects', '/issues/WEB-1', '/issues/42/hashes', '/issues/42/tags/user', '/issues?project=7', '/../organizations', '/issues/%2e%2e', 'issues'])(
    'refuses %s',
    (path) => {
      expect(() => ofSentry(path)).toThrow();
    },
  );

  it('leaves out who it happened to and what their request carried', () => {
    const event = {
      title: 'TypeError',
      user: { email: 'persona@gmail.com' },
      tags: [
        { key: 'user.id', value: '7' },
        { key: 'release', value: '2.4.0' },
      ],
      entries: [{ type: 'request', data: { method: 'POST', url: 'https://pedidos.example.com/pagar?correo=x', cookies: [['s', '1']], data: { card: '4' } } }],
    };

    expect(ofSentry('/issues/42/events/latest').shape!(event, {})).toEqual({
      title: 'TypeError',
      tags: [{ key: 'release', value: '2.4.0' }],
      entries: [{ type: 'request', data: { method: 'POST', url: 'https://pedidos.example.com/pagar' } }],
    });
  });

  it('says the next page, when there is one', () => {
    const link =
      '<https://sentry.example.com/a>; rel="previous"; results="false"; cursor="0:0:1", <https://sentry.example.com/b>; rel="next"; results="true"; cursor="0:100:0"';

    expect(ofSentry('/issues').shape!([{ id: '1' }], { link })).toEqual({ items: [{ id: '1' }], next: '0:100:0' });
    expect(ofSentry('/issues').shape!([], { link: link.replace('results="true"', 'results="false"') })).toEqual({ items: [] });
  });
});

describe('Jenkins', () => {
  it('reads the builds of its job, its log and the jobs inside', () => {
    expect(plain(ofJenkins('/builds?limit=500').path)).toMatch(/^\/job\/tienda\/job\/main\/api\/json\?tree=builds\[.*\]\{0,50\}$/);
    expect(ofJenkins('/builds/lastFailedBuild/log')).toMatchObject({ path: '/job/tienda/job/main/lastFailedBuild/consoleText', tail: 30_000 });
    // A branch's name keeps its slash written, as Jenkins has it.
    const branch = '/job/tienda/job/main/job/feat%252Fcupones/7/consoleText';
    expect([ofJenkins('/jobs/feat%2Fcupones/builds/7/log').path, ofJenkins('/jobs/feat%252Fcupones/builds/7/log').path]).toEqual([branch, branch]);
  });

  it.each(['/config.xml', '/builds/7/stop', '/builds/7/artifact/x', '/builds?tree=actions', '/jobs/../x', '/script'])('refuses %s', (path) => {
    expect(() => ofJenkins(path)).toThrow();
  });

  it('says only the tests that failed', () => {
    const report = {
      failCount: 1,
      passCount: 9,
      skipCount: 0,
      suites: [
        {
          cases: [
            { className: 'cart', name: 'suma', status: 'PASSED' },
            { className: 'cart', name: 'cupón', status: 'REGRESSION', errorDetails: 'esperaba 2', errorStackTrace: 'at cart.ts:3' },
          ],
        },
      ],
    };

    expect(ofJenkins('/builds/7/tests').shape!(report, {})).toEqual({
      failed: 1,
      passed: 9,
      skipped: 0,
      tests: [{ name: 'cart › cupón', error: 'esperaba 2', trace: 'at cart.ts:3' }],
    });
  });

  it('lists the jobs inside folders to choose one', async () => {
    const json = async () => ({ jobs: [{ name: 'tienda', jobs: [{ name: 'main' }] }, { name: 'deploy' }] });

    expect(await jenkins.probe(json)).toEqual(['deploy', 'tienda', 'tienda/main']);
  });
});

describe('any other API', () => {
  const read = (path: string) => readApi(['/v1/logs/*', '/v1/traces/**', '/health'], askedPath(path)).path;

  it('reads only the paths written for it', () => {
    expect(read('/v1/logs/pagos?q=a%20b')).toBe('/v1/logs/pagos?q=a+b');
    expect(read('/v1/traces/7/spans')).toBe('/v1/traces/7/spans');
    for (const path of ['/v1/logs', '/v1/logs/a/b', '/v1/traces', '/v1/users', '/v1/logs/..%2f..%2fusers']) expect(() => read(path)).toThrow();
  });

  it('takes only what is a path', () => {
    expect(['/v1/logs/', 'v1', '/a?b=1', '/', '/a/**/b', '/a/../b'].map(readablePath)).toEqual(['/v1/logs', null, null, null, null, null]);
  });
});
