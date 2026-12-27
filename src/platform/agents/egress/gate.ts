import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { hostOf, isLoopback } from './hosts.js';
import { InternalAddress, isInternal, publicLookup } from './internal.js';

// The way out of an agent (one per process of an agent, on loopback, like
// the actions server): an HTTP proxy that says which sites it goes to. It
// opens nothing it carries: an https connection passes as it is.

export interface Gate {
  // What sends the agent, and what it starts, through here.
  env: Record<string, string>;
  close: () => Promise<void>;
}

const LOCAL = 'localhost,127.0.0.1,::1';

// Its own headers and the connection's, which don't go on.
const HOP = ['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade'];

function forwarded(headers: IncomingMessage['headers']): IncomingMessage['headers'] {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP.includes(name)));
}

// What an agent held to its list may go to. `named`: the sites written one
// by one by a person, which may be in the installation's own network.
export interface Limits {
  allows: (host: string) => boolean;
  named: (host: string) => boolean;
}

const REFUSED = 'ronin: este sitio no está permitido en el repositorio. Un administrador lo permite en Ajustes, en Salida a Internet.\n';

// `onHost`: each site it goes out to, the first time. Without `limits`,
// it goes to any.
export async function openGate(onHost: (host: string) => void, limits?: Limits): Promise<Gate> {
  const seen = new Set<string>();
  const sockets = new Set<Duplex>();
  const keep = <S extends Duplex>(socket: S): S => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    return socket;
  };
  const tell = (host: string) => {
    if (seen.has(host) || isLoopback(host)) return;
    seen.add(host);
    onHost(host);
  };
  const refused = (host: string) => limits !== undefined && (!limits.allows(host) || (isInternal(host) && !limits.named(host)));
  // The name is checked once more when it's known where it points.
  const lookup = (host: string) => (limits && !limits.named(host) ? { lookup: publicLookup } : {});

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const refuse = (status: number) => {
      if (res.headersSent) return void res.destroy();
      if (status === 403) res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end(REFUSED);
      else res.writeHead(status).end();
    };
    const url = URL.parse(req.url ?? '');
    const host = url?.protocol === 'http:' ? hostOf(url.hostname) : null;
    if (!url || !host) return refuse(400);

    tell(host);
    if (refused(host)) return refuse(403);

    const out = httpRequest({
      host,
      port: url.port || 80,
      method: req.method,
      path: `${url.pathname}${url.search}`,
      // The site that was checked, not the one the client says.
      headers: { ...forwarded(req.headers), host: url.host },
      ...lookup(host),
    });
    out.on('socket', (socket: Socket) => keep(socket));
    out.on('response', (answer) => {
      res.writeHead(answer.statusCode ?? 502, forwarded(answer.headers));
      answer.on('error', () => res.destroy());
      answer.pipe(res);
    });
    out.on('error', (error) => refuse(error instanceof InternalAddress ? 403 : 502));
    res.on('close', () => out.destroy());
    req.on('error', () => out.destroy());
    req.pipe(out);
  });

  server.on('connection', keep);
  server.on('connect', (req: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on('error', () => client.destroy());
    const url = URL.parse(`http://${req.url ?? ''}`);
    const host = url ? hostOf(url.hostname) : null;
    if (!url || !host) return void client.end('HTTP/1.1 400 Bad Request\r\n\r\n');

    tell(host);
    const forbid = () => client.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n${REFUSED}`);
    if (refused(host)) return void forbid();

    let up = false;
    // URL leaves out the port when it's 80.
    const out = keep(connect({ host, port: Number(url.port || 80), ...lookup(host) }));
    out.once('connect', () => {
      up = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) out.write(head);
      out.pipe(client);
      client.pipe(out);
    });
    out.on('error', (error) => {
      if (up) client.destroy();
      else if (error instanceof InternalAddress) forbid();
      else client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
    // Not destroyed: what's left to write to it still goes.
    out.once('close', () => {
      client.end();
      client.resume();
    });
    client.once('close', () => out.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    env: {
      HTTP_PROXY: url,
      HTTPS_PROXY: url,
      http_proxy: url,
      https_proxy: url,
      NO_PROXY: LOCAL,
      no_proxy: LOCAL,
      // Node's own fetch and http read the ones above only with this.
      NODE_USE_ENV_PROXY: '1',
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}
