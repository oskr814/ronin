import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isOwnAddress, toolGet } from './request.js';

// The one GET to a tool's server (#1670): what it may reach, and how much it brings.

let server: Server;
let base: string;
const asked: Array<{ url?: string; auth?: string }> = [];
let posted = '';
const any = () => false;

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push({ url: req.url, auth: req.headers.authorization });
    if (req.method === 'POST') {
      req.on('data', (chunk: Buffer) => (posted += chunk.toString()));

      return void req.on('end', () => res.end(req.headers['content-type']));
    }
    if (req.url === '/moved') return void res.writeHead(302, { location: `${base}/elsewhere` }).end();
    if (req.url === '/log') return void res.end(`${'x'.repeat(100_000)}\nel final`);
    if (req.url === '/huge') return void res.end('x'.repeat(9_000_000));

    return void res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

describe("a request to a tool's server", () => {
  it('goes with its headers and brings the answer', async () => {
    const answer = await toolGet({ url: `${base}/v1`, headers: { authorization: 'Bearer abc' } }, any);

    expect(answer).toMatchObject({ status: 200, text: '{"ok":true}' });
    expect(asked.at(-1)).toEqual({ url: '/v1', auth: 'Bearer abc' });
  });

  it('sends what ronin writes as JSON', async () => {
    const answer = await toolGet({ url: `${base}/query`, headers: {}, body: { from: 'now-1h', texto: 'sesión' } }, any);

    expect([answer.text, JSON.parse(posted)]).toEqual(['application/json', { from: 'now-1h', texto: 'sesión' }]);
  });

  it("doesn't reach this machine, by its address or by a name", async () => {
    const before = asked.length;

    await expect(toolGet({ url: `${base}/v1`, headers: {} })).rejects.toMatchObject({ reason: 'blocked' });
    await expect(toolGet({ url: base.replace('127.0.0.1', 'localhost'), headers: {} })).rejects.toMatchObject({ reason: 'blocked' });
    expect(asked).toHaveLength(before);
  });

  it("doesn't follow a redirect, which would take the credential elsewhere", async () => {
    const answer = await toolGet({ url: `${base}/moved`, headers: { authorization: 'Bearer abc' } }, any);

    expect(answer.status).toBe(302);
    expect(asked.at(-1)!.url).toBe('/moved');
  });

  it('brings only the end of a log, and refuses an answer that is too big', async () => {
    const log = await toolGet({ url: `${base}/log`, headers: {}, tail: 20 }, any);

    expect(log.text).toBe(`${'x'.repeat(11)}\nel final`);
    await expect(toolGet({ url: `${base}/huge`, headers: {} }, any)).rejects.toMatchObject({ reason: 'too_big' });
  });

  it('says a server that does not answer', async () => {
    await expect(toolGet({ url: 'http://127.0.0.1:1/', headers: {} }, any)).rejects.toMatchObject({ reason: 'unreachable' });
  });
});

it('tells its own addresses, also written as IPv6, from those of a network', () => {
  const own = ['127.0.0.1', '127.8.8.8', '0.0.0.0', '169.254.169.254', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1'];

  expect(own.filter((ip) => !isOwnAddress(ip))).toEqual([]);
  expect(isOwnAddress('203.0.113.7')).toBe(false);
});
