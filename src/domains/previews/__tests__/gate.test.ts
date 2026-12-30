import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, request, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { createGate, portOf } = await import('../gate/gate.js');

const servers: Server[] = [];
async function listen(server: Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const app = (handle: RequestListener) => listen(createServer(handle));

async function gateTo(ports: Record<number, number>) {
  const seen = vi.fn();
  const forget = vi.fn();
  const gate = await listen(
    createGate({ behind: async (port) => (ports[port] ? { repo: 'northwind/shoppingcart', pr: port - 20000, local: ports[port] } : undefined), forget, seen }),
  );

  return { gate, seen, forget };
}

// As `tailscale serve` sends it: the Host the browser asked for, and who asks.
function ask(gate: number, host: string, opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: IncomingMessage['headers']; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: gate, method: opts.method ?? 'GET', path: opts.path ?? '/', headers: { host, ...opts.headers } }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

describe("the previews' gate", () => {
  it('sends each request to the app of its port, as it came, and says who asks', async () => {
    // Arrange
    const web = await app((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        res.setHeader('Set-Cookie', ['a=1', 'b=2']);
        res.writeHead(201);
        res.end(`web ${req.method} ${req.url} ${req.headers.host} ${req.headers.cookie} ${body}`);
      });
    });
    const api = await app((_req, res) => res.end('api'));
    const { gate, seen } = await gateTo({ 20001: web, 20002: api });

    // Act
    const page = await ask(gate, 'previews.example.ts.net:20001', {
      method: 'POST',
      path: '/pedidos?x=1',
      headers: { cookie: 's=9', 'tailscale-user-login': 'Persona@Example.com' },
      body: 'hola',
    });
    const data = await ask(gate, 'previews.example.ts.net:20002');

    // Assert
    expect(page).toMatchObject({ status: 201, body: 'web POST /pedidos?x=1 previews.example.ts.net:20001 s=9 hola' });
    expect(page.headers['set-cookie']).toEqual(['a=1', 'b=2']);
    expect(data.body).toBe('api');
    expect(seen.mock.calls).toEqual([
      ['persona@example.com', expect.objectContaining({ pr: 1 })],
      [null, expect.objectContaining({ pr: 2 })],
    ]);
  });

  it('answers 404 for a port no preview has, and for a Host without one', async () => {
    const { gate, seen } = await gateTo({});

    const unknown = await ask(gate, 'previews.example.ts.net:20009');
    const none = await ask(gate, 'previews.example.ts.net');

    expect([unknown.status, none.status]).toEqual([404, 404]);
    expect(seen).not.toHaveBeenCalled();
  });

  it('says the app did not answer, and looks again for where it is', async () => {
    const gone = await app(() => {});
    await new Promise((resolve) => servers.pop()!.close(resolve));
    const { gate, forget } = await gateTo({ 20001: gone });

    const answer = await ask(gate, 'h:20001');

    expect(answer.status).toBe(502);
    expect(forget).toHaveBeenCalled();
  });

  it('hands over the headers of a stream before it says anything, and stops the app when whoever asked leaves', async () => {
    // Arrange
    let left: () => void;
    const appLeft = new Promise<void>((resolve) => (left = resolve));
    const events = await app((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
      res.on('close', () => left());
    });
    const { gate } = await gateTo({ 20001: events });

    // Act
    const type = await new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: gate, headers: { host: 'h:20001' } }, (res) => {
        resolve(res.headers['content-type']);
        res.on('error', () => {});
        req.destroy();
      });
      req.on('error', reject);
      req.end();
    });

    // Assert
    expect(type).toBe('text/event-stream');
    await appLeft;
  });

  it('passes a websocket through, both ways', async () => {
    // Arrange
    const server = createServer();
    server.on('upgrade', (req, socket) => {
      socket.on('error', () => {});
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n${req.headers['sec-websocket-protocol']}|`);
      socket.on('data', (chunk) => socket.end(`eco ${chunk}`));
    });
    const hmr = await listen(server);
    const { gate, seen } = await gateTo({ 20001: hmr });

    // Act
    const got = await new Promise<string>((resolve, reject) => {
      let all = '';
      let said = false;
      const socket = connect(gate, '127.0.0.1', () =>
        socket.write('GET /hmr HTTP/1.1\r\nHost: h:20001\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n'),
      );
      socket.on('data', (chunk) => {
        all += chunk;
        if (all.includes('vite-hmr|') && !said) {
          said = true;
          socket.write('hola');
        }
      });
      socket.on('close', () => resolve(all));
      socket.on('error', reject);
    });

    // Assert
    expect(got).toContain('101 Switching Protocols');
    expect(got).toContain('vite-hmr|eco hola');
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('reads the port of a Host', () => {
    expect(['h:20001', '[fd7a::1]:20002', 'h', 'h:0', 'h:99999', undefined].map(portOf)).toEqual([20001, 20002, null, null, null, null]);
  });
});
