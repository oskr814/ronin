import { existsSync } from 'node:fs';
import { lookup as resolveHost } from 'node:dns';
import { request as http, type IncomingHttpHeaders } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { networkInterfaces } from 'node:os';

// One request to a tool a person connected (#1670): a GET, or a POST with what
// ronin itself writes (ToolRead.body, #1671). Its address may be one of a
// company's network, and it's ronin that calls: so never itself nor what runs
// next to it, and a redirect isn't followed, which would take the credential
// to another server. The address is checked as it connects, not before: a
// name that changes in between gets nowhere.

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 8_000_000;
// Of what only its end is read: a build's log.
const MAX_TAIL_BYTES = 64_000_000;

export type ToolFailure = 'unreachable' | 'blocked' | 'timeout' | 'too_big';

export class ToolRequestError extends Error {
  constructor(
    message: string,
    readonly reason: ToolFailure,
  ) {
    super(message);
  }
}

export interface ToolAnswer {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

export interface ToolRequest {
  url: string;
  headers: Record<string, string>;
  // Only its last characters, however long it is.
  tail?: number;
  body?: object;
}

export type ToolGet = (asked: ToolRequest) => Promise<ToolAnswer>;

// Itself, this machine's own addresses and a cloud's metadata; in a
// container, also its network, where its database and the previews are.
function ownAddresses(container = existsSync('/.dockerenv')): BlockList {
  const list = new BlockList();
  list.addSubnet('0.0.0.0', 8, 'ipv4');
  list.addSubnet('127.0.0.0', 8, 'ipv4');
  list.addSubnet('169.254.0.0', 16, 'ipv4');
  list.addSubnet('224.0.0.0', 3, 'ipv4');
  list.addAddress('::', 'ipv6');
  list.addAddress('::1', 'ipv6');
  list.addAddress('fd00:ec2::254', 'ipv6');
  list.addSubnet('fe80::', 10, 'ipv6');
  list.addSubnet('ff00::', 8, 'ipv6');
  for (const own of Object.values(networkInterfaces()).flat()) {
    if (!own) continue;
    const family = own.family === 'IPv4' ? 'ipv4' : 'ipv6';
    list.addAddress(own.address, family);
    const bits = Number(own.cidr?.split('/')[1]);
    if (container && bits) list.addSubnet(own.address, bits, family);
  }

  return list;
}

export function isOwnAddress(address: string, list = ownAddresses()): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;

  return list.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

const BLOCKED = 'esa dirección es de la propia instalación, y no se puede consultar';

// Every address the name has must pass, and the connection goes to those.
function guardedLookup(refused: (address: string) => boolean): LookupFunction {
  return (host, options, done) => {
    resolveHost(host, { ...options, all: true }, (error, found) => {
      if (error) return done(error, '', 0);
      if (!found.length || found.some(({ address }) => refused(address))) return done(new ToolRequestError(BLOCKED, 'blocked'), '', 0);
      if (options.all) return done(null, found);

      return done(null, found[0]!.address, found[0]!.family);
    });
  };
}

export async function toolGet({ url, headers, tail, body }: ToolRequest, refused: (address: string) => boolean = isOwnAddress): Promise<ToolAnswer> {
  const target = new URL(url);
  const literal = target.hostname.replace(/^\[|\]$/g, '');
  // An address written as such is never looked up.
  if (isIP(literal) && refused(literal)) throw new ToolRequestError(BLOCKED, 'blocked');

  const max = tail ? MAX_TAIL_BYTES : MAX_BYTES;
  const signal = AbortSignal.timeout(TIMEOUT_MS);

  return new Promise<ToolAnswer>((resolve, reject) => {
    const fail = (error: Error) => {
      if (error instanceof ToolRequestError) return reject(error);
      if (signal.aborted) return reject(new ToolRequestError('no respondió a tiempo', 'timeout'));

      return reject(new ToolRequestError(`no responde en esa dirección (${(error as NodeJS.ErrnoException).code ?? error.message})`, 'unreachable'));
    };
    const sent = body && JSON.stringify(body);
    const send = target.protocol === 'https:' ? https : http;
    const call = send(
      target,
      {
        method: sent ? 'POST' : 'GET',
        headers: { ...headers, ...(sent ? { 'content-type': 'application/json' } : {}), 'accept-encoding': 'identity', 'user-agent': 'ronin' },
        lookup: guardedLookup(refused),
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let kept = 0;
        let size = 0;
        res.on('error', fail);
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > max) return void res.destroy(new ToolRequestError('la respuesta es demasiado grande', 'too_big'));
          chunks.push(chunk);
          kept += chunk.length;
          // Four bytes is the most a character takes.
          while (tail && kept - chunks[0]!.length > tail * 4) kept -= chunks.shift()!.length;
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text: tail && text.length > tail ? text.slice(-tail) : text });
        });
      },
    );
    call.on('error', fail);
    call.end(sent);
  });
}
