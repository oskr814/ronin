import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openGate, type Gate } from './gate.js';

describe('openGate', () => {
  let site: Server;
  let port: number;
  let got: IncomingMessage | null;
  let gate: Gate;
  let told: string[];

  beforeEach(async () => {
    got = null;
    told = [];
    site = createServer((req, res) => {
      got = req;
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => res.writeHead(201, { 'x-sitio': 'sí'.length }).end(`${req.method} ${req.url} ${body}`));
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    port = (site.address() as AddressInfo).port;
    gate = await openGate((host) => told.push(host));
  });
  afterEach(async () => {
    await gate.close();
    site.closeAllConnections();
    await new Promise((done) => site.close(done));
  });

  const proxy = () => new URL(gate.env.HTTP_PROXY!);
  // An http request through the proxy: its whole address, as a client with a proxy sends it.
  const ask = (path: string, body = '') =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request({ host: proxy().hostname, port: proxy().port, path, method: 'POST', headers: { 'proxy-authorization': 'x' } }, (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode!, body: text }));
      });
      req.on('error', reject);
      req.end(body);
    });
  // A tunnel, as for https: what comes back until it closes.
  const tunnel = (to: string, send = '') =>
    new Promise<{ text: string; socket: Socket }>((resolve, reject) => {
      const socket = connect(Number(proxy().port), proxy().hostname, () => socket.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`));
      let text = '';
      let sent = false;
      socket.on('data', (chunk) => {
        text += chunk;
        if (!sent && text.includes(' 200 ')) {
          sent = true;
          socket.write(send);
        }
      });
      socket.on('close', () => resolve({ text, socket }));
      socket.on('error', reject);
    });

  it('carries an http request and its answer, without the headers meant for it', async () => {
    const answer = await ask(`http://127.0.0.1:${port}/a?b=1`, 'cuerpo');

    expect(answer).toEqual({ status: 201, body: 'POST /a?b=1 cuerpo' });
    expect(got!.headers).toMatchObject({ host: expect.any(String) });
    expect(got!.headers['proxy-authorization']).toBeUndefined();
  });

  it('carries a tunnel both ways, to its end', async () => {
    const { text } = await tunnel(`127.0.0.1:${port}`, 'GET /t HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');

    expect(text).toMatch(/^HTTP\/1.1 200 Connection Established/);
    expect(text).toContain('GET /t');
  });

  it('says each site once, and not its own machine', async () => {
    const first = await tunnel('No-Existe.invalid:443');
    await tunnel('no-existe.invalid:443');
    const plain = await ask('http://otro.invalid/');
    await ask(`http://127.0.0.1:${port}/`);

    expect(first.text).toContain('502');
    expect(plain.status).toBe(502);
    expect(told).toEqual(['no-existe.invalid', 'otro.invalid']);
  });

  describe('held to a list', () => {
    const hold = async (allowed: string[], named: string[] = []) => {
      await gate.close();
      gate = await openGate((host) => told.push(host), { allows: (host) => allowed.includes(host), named: (host) => named.includes(host) });
    };

    it("turns down a site that isn't on it, and says so", async () => {
      await hold(['permitido.invalid']);

      const plain = await ask('http://otro.invalid/');
      const secure = await tunnel('otro.invalid:443');
      const allowed = await tunnel('permitido.invalid:443');

      expect(plain).toMatchObject({ status: 403, body: expect.stringContaining('Salida a Internet') });
      expect(secure.text).toMatch(/^HTTP\/1.1 403 /);
      expect(allowed.text).toContain('502');
      expect(told).toEqual(['otro.invalid', 'permitido.invalid']);
    });

    it("doesn't get inside through it, by address or by a name that points there", async () => {
      const inside = ['127.0.0.1', 'localhost'];
      await hold(inside);

      const answers = await Promise.all(inside.flatMap((host) => [ask(`http://${host}:${port}/`), tunnel(`${host}:${port}`)]));

      expect(answers.map((a) => ('status' in a ? String(a.status) : a.text.split(' ')[1]))).toEqual(['403', '403', '403', '403']);
      expect(got).toBeNull();
    });

    it('gets to one inside that a person named, as the site it was checked for', async () => {
      await hold(['localhost'], ['localhost']);

      const answer = await ask(`http://localhost:${port}/a`);

      expect(answer.status).toBe(201);
      expect(got!.headers.host).toBe(`localhost:${port}`);
    });
  });

  it("turns down what isn't a site", async () => {
    expect((await ask('/solo-una-ruta')).status).toBe(400);
    expect((await tunnel('-:443')).text).toContain('400');
    expect(told).toEqual([]);
  });

  it('closes with a tunnel still open', async () => {
    const open = connect(Number(proxy().port), proxy().hostname, () => open.write(`CONNECT 127.0.0.1:${port} HTTP/1.1\r\n\r\n`));
    await new Promise((done) => open.once('data', done));
    const closed = new Promise((done) => open.once('close', done));

    await gate.close();
    await closed;
    gate = await openGate(() => {});
  });
});
