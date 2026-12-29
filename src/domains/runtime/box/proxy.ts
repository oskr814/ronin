import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { Transform } from 'node:stream';

// What runs first in an app's box (box.ts, #1586): the box has a network of
// its own, so its `localhost` is nobody else's, and this joins it to the rest.
//
// Inwards, the ports the compose publishes answer on the box's localhost, as
// on a developer's machine. Outwards, each app has a door that hands requests
// to it as if they came from localhost, and gives back its answers with the
// local URLs changed to the public ones: the page opens on another machine
// with the repo's own configuration.
//
// It's handed to the box as text (box.ts), so it takes nothing but node's.

export interface BoxPort {
  // The door's, on the box's network.
  listen: number;
  // The app's, on the box's localhost.
  port: number;
  // Its URL for whoever opens it, without a path.
  public: string;
}

export interface BoxNetwork {
  apps: BoxPort[];
  // A service's port, on the box's localhost.
  services: Array<{ port: number; host: string; to: number }>;
}

type Rewrite = (text: string) => string;
type Found = { start: number; end: number; text: string };

// Longer than any address below, with what's looked at after it.
const HOLD = 320;
const TEXT = /^(text\/|application\/([\w.+-]*\+)?(json|javascript|xml|x-javascript|ecmascript|manifest\+json)|image\/svg)/i;
const FORM = /^application\/(json|x-www-form-urlencoded)/i;
const BODY_MAX = 1024 * 1024;
const FORWARDED = ['x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'forwarded'];

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Addresses as they're found in a page: also escaped in JSON (`http:\/\/`)
// and encoded in another URL's query.
const addresses = (hosts: string) => new RegExp(`\\b(http|ws)(s?)(:|%3A)((?:\\\\?\\/){2}|%2F%2F)(${hosts})(?:(:|%3A)(\\d{1,5}))?(?![\\w.-]|:\\d|%3A\\d)`, 'gi');

const defaultPort = (secure: boolean) => (secure ? 443 : 80);

function finder(hosts: string, target: (port: number) => URL | undefined): (text: string) => Found[] {
  const pattern = addresses(hosts);

  return (text) =>
    [...text.matchAll(pattern)].flatMap((match) => {
      const [whole, kind, s, colon, slashes, , , port] = match;
      const to = target(Number(port ?? defaultPort(s !== '')));
      if (!to) return [];

      const scheme = `${kind!.toLowerCase()}${to.protocol === 'https:' ? 's' : ''}`;
      const at = to.port ? `${colon}${to.port}` : '';

      return [{ start: match.index, end: match.index + whole.length, text: `${scheme}${colon}${slashes}${to.hostname}${at}` }];
    });
}

const replaced = (text: string, found: Found[]) => {
  let at = 0;
  let out = '';
  for (const f of found) {
    out += text.slice(at, f.start) + f.text;
    at = f.end;
  }

  return out + text.slice(at);
};

export function rewrites(apps: BoxPort[]): { find: (text: string) => Found[]; out: Rewrite; back: Rewrite } {
  const publicOf = new Map(apps.map((app) => [app.port, new URL(app.public)]));
  const localOf = new Map(apps.map((app) => [publicPort(app.public), new URL(`http://localhost:${app.port}`)]));
  const hosts = [...new Set(apps.map((app) => escaped(new URL(app.public).hostname)))].join('|');
  const find = finder('localhost|127\\.0\\.0\\.1', (port) => publicOf.get(port));
  const findBack = finder(hosts, (port) => localOf.get(port));

  return { find, out: (text) => replaced(text, find(text)), back: (text) => replaced(text, findBack(text)) };
}

function publicPort(url: string): number {
  const { port, protocol } = new URL(url);

  return Number(port || defaultPort(protocol === 'https:'));
}

// An address may be split between two chunks: what could be the start of one
// waits for the next. The rest goes on at once, or a page that streams
// would stop doing it. By bytes (latin1), so no character is ever broken.
export function rewriteStream(find: (text: string) => Found[]): Transform {
  let kept = '';

  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const text = kept + chunk.toString('latin1');
      const waits = /(?:h|w)[\w:/\\%.-]*$/i.exec(text.slice(-HOLD));
      const cut = waits ? Math.max(0, text.length - HOLD) + waits.index : text.length;
      const whole = find(text).filter((f) => f.start < cut);
      const end = Math.max(cut, whole.at(-1)?.end ?? 0);
      kept = text.slice(end);
      done(null, Buffer.from(replaced(text.slice(0, end), whole), 'latin1'));
    },
    flush(done) {
      done(null, Buffer.from(replaced(kept, find(kept)), 'latin1'));
    },
  });
}

// As if whoever asks were on localhost. The names a proxy before this one
// left would give the app the public ones back.
export function requestHeaders(headers: IncomingHttpHeaders, port: number, back: Rewrite): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = { ...headers, host: port === 80 ? 'localhost' : `localhost:${port}` };
  for (const name of FORWARDED) delete out[name];
  for (const name of ['origin', 'referer']) if (typeof out[name] === 'string') out[name] = back(out[name]);

  return out;
}

export function responseHeaders(headers: IncomingHttpHeaders, out: Rewrite): Record<string, string | string[]> {
  const cookie = (value: string) => value.replace(/;\s*domain=\.?(localhost|127\.0\.0\.1)(?=;|$)/i, '');

  return Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) => {
      if (value === undefined) return [];
      if (name === 'set-cookie') return [[name, (value as string[]).map((v) => out(cookie(v)))]];

      return [[name, Array.isArray(value) ? value.map(out) : out(value)]];
    }),
  );
}

async function smallForm(req: IncomingMessage): Promise<Buffer | null> {
  const length = Number(req.headers['content-length'] ?? NaN);
  if (!(length <= BODY_MAX) || !FORM.test(req.headers['content-type'] ?? '') || req.headers['content-encoding']) return null;

  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);

  return Buffer.concat(chunks);
}

function door(app: BoxPort, { find, out, back }: ReturnType<typeof rewrites>): http.Server {
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const headers: IncomingHttpHeaders = { ...requestHeaders(req.headers, app.port, back), 'accept-encoding': 'identity' };
    const form = await smallForm(req);
    const body = form && Buffer.from(back(form.toString('latin1')), 'latin1');
    if (body) headers['content-length'] = String(body.length);

    const asked = http.request({ host: '127.0.0.1', port: app.port, path: back(req.url ?? '/'), method: req.method, headers, agent: false }, (from) => {
      const given = responseHeaders(from.headers, out);
      const rewrite = TEXT.test(from.headers['content-type'] ?? '') && !from.headers['content-encoding'] && req.method !== 'HEAD';
      if (rewrite) delete given['content-length'];
      res.writeHead(from.statusCode ?? 502, given);
      if (rewrite) res.flushHeaders();
      from.on('error', () => res.destroy());
      if (rewrite) from.pipe(rewriteStream(find)).pipe(res);
      else from.pipe(res);
    });
    asked.on('error', () => {
      if (res.headersSent) return res.destroy();

      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }).end('La aplicación no responde.');
    });
    res.on('close', () => asked.destroy());
    if (body) asked.end(body);
    else req.pipe(asked);
  };

  const server = http.createServer((req, res) => void answer(req, res).catch(() => res.destroy()));
  // A hot reload's websocket, as it is.
  server.on('upgrade', (req, socket, head) => {
    const to = net.connect(app.port, '127.0.0.1', () => {
      const headers = Object.entries(requestHeaders(req.headers, app.port, back)).flatMap(([name, value]) => [value ?? []].flat().map((v) => `${name}: ${v}`));
      to.write([`${req.method} ${back(req.url ?? '/')} HTTP/1.1`, ...headers, '', ''].join('\r\n'));
      to.write(head);
      socket.pipe(to).pipe(socket);
    });
    to.on('error', () => socket.destroy());
    socket.on('error', () => to.destroy());
    socket.on('close', () => to.destroy());
  });

  return server;
}

function forward({ host, to }: BoxNetwork['services'][number]): net.Server {
  return net.createServer((socket) => {
    const service = net.connect(to, host);
    socket.on('error', () => service.destroy());
    service.on('error', () => socket.destroy());
    socket.on('close', () => service.destroy());
    socket.pipe(service).pipe(socket);
  });
}

// `address`: where the doors listen. Not on every interface: an app may have
// the same port on its localhost.
export function openBox(network: BoxNetwork, address: string): net.Server[] {
  const both = rewrites(network.apps);
  const listen = (server: net.Server, port: number, on: string) =>
    server.on('error', (error) => console.error(`${on}:${port}: ${error.message}`)).listen(port, on);

  return [
    ...network.services.map((service) => listen(forward(service), service.port, '127.0.0.1')),
    ...network.apps.map((app) => listen(door(app, both), app.listen, address)),
  ];
}

if (process.env.RONIN_BOX_NETWORK) {
  const address = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && !i.internal && i.family === 'IPv4')?.address;
  openBox(JSON.parse(process.env.RONIN_BOX_NETWORK) as BoxNetwork, address ?? '0.0.0.0');
}
