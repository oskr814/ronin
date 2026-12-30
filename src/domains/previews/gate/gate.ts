import { Agent, createServer, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { log } from '@platform/logger.js';
import type { Behind } from './ports.js';

// The one way in to every preview on the tailnet: `tailscale serve` sends
// all their public ports here, and each request goes on to the app its port
// is of. It lives in ronin's server, not in a preview's own process
// (live-edit/proxy.ts), so no preview is ever without it.
//
// The port comes in the Host the browser asked for. One made up gains
// nothing: who asks is looked at for the preview that port is of.
//
// Who asks, Tailscale says: serve takes out any Tailscale-User-Login that
// comes from outside and puts the account's own. On every request, also the
// ones a page makes to its API on another port, which carry no cookie. A
// machine with a tag has none.

export const IDENTITY = 'tailscale-user-login';

export interface GateOptions {
  behind: (port: number) => Promise<Behind | undefined>;
  // What there answered no longer does.
  forget?: () => void;
  // Told of each request, with who asks (null: Tailscale doesn't say).
  seen: (email: string | null, preview: Behind) => void;
}

export function portOf(host: string | undefined): number | null {
  const port = Number(/:(\d{1,5})$/.exec(host ?? '')?.[1]);

  return port > 0 && port <= 65535 ? port : null;
}

// Without keeping connections: a dev server that restarts closes the ones it had.
const agent = new Agent({ keepAlive: false });

function withoutConnection(headers: OutgoingHttpHeaders): OutgoingHttpHeaders {
  const { connection: _connection, 'keep-alive': _keepAlive, ...rest } = headers;

  return rest;
}

export function createGate(opts: GateOptions): Server {
  const find = async (req: IncomingMessage): Promise<Behind | undefined> => {
    const port = portOf(req.headers.host);
    const preview = port === null ? undefined : await opts.behind(port);
    if (preview) opts.seen(emailOf(req), preview);

    return preview;
  };

  const server = createServer((req, res) => {
    find(req)
      .then((preview) =>
        preview ? forward(req, res, preview.local) : refuse(res, 404, 'Esta preview no está arriba. Se puede volver a levantar desde el tablero.'),
      )
      .catch((error) => {
        log.error(`preview: falló ${req.method} ${req.headers.host}`, error);
        refuse(res, 502, 'No se pudo abrir la preview. Se puede volver a intentar.');
      });
  });

  // The hot reload's websocket (and any other): as it came.
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    find(req)
      .then((preview) => (preview ? tunnel(req, socket, head, preview.local) : socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')))
      .catch((error) => {
        log.error(`preview: falló el websocket de ${req.headers.host}`, error);
        socket.destroy();
      });
  });
  // An upload or a stream may take as long as the app lets it.
  server.requestTimeout = 0;

  function forward(req: IncomingMessage, res: ServerResponse, port: number): void {
    const upstream = httpRequest({ agent, host: '127.0.0.1', port, method: req.method, path: req.url, headers: withoutConnection(req.headers) }, (app) => {
      res.writeHead(app.statusCode ?? 502, app.statusMessage, withoutConnection(app.headers));
      // A stream that hasn't said anything yet has already answered.
      res.flushHeaders();
      app.on('error', () => res.destroy());
      app.pipe(res);
    });
    upstream.on('error', (error) => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }

      opts.forget?.();
      log.info(`preview: la aplicación no respondió en ${req.headers.host}: ${error.message}`);
      refuse(res, 502, 'La aplicación no respondió. Si se está reiniciando, vuelve a cargar en unos segundos.');
    });
    // Whoever asked left: the app stops too.
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  }

  function tunnel(req: IncomingMessage, socket: Duplex, head: Buffer, port: number): void {
    const app = connect(port, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      app.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) app.write(head);
      socket.pipe(app).pipe(socket);
    });
    const end = () => {
      socket.destroy();
      app.destroy();
    };
    app.on('error', () => {
      opts.forget?.();
      end();
    });
    app.on('close', end);
    socket.on('close', end);
  }

  return server;
}

function emailOf(req: IncomingMessage): string | null {
  const value = req.headers[IDENTITY];

  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : null;
}

function refuse(res: ServerResponse, status: number, text: string): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }

  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(
    `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Preview</title><body style="font:15px system-ui;padding:32px;color:#1c2236">${text}</body></html>`,
  );
}
