import type { IncomingMessage } from 'node:http';

// A request's body in memory, with a limit on what it takes: its size
// and how long it can take to arrive. Whoever can reach a listener chooses
// both.

export type BodyRefusal = 408 | 413;

// Why it wasn't read, as the status to answer with. The rest of the body is
// still on its way: answer with REFUSED_HEADERS, so the connection closes.
export class BodyRefusedError extends Error {
  constructor(readonly status: BodyRefusal) {
    super({ 408: 'el cuerpo tardó demasiado en llegar', 413: 'el cuerpo pesa demasiado' }[status]);
    this.name = new.target.name;
  }
}

export const REFUSED_HEADERS = { Connection: 'close' };

export interface BodyLimits {
  max: number;
  timeoutMs?: number;
}

export async function readCapped(req: IncomingMessage, { max, timeoutMs }: BodyLimits): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > max) throw new BodyRefusedError(413);

  // By hand and not with `for await`: leaving that loop early destroys the
  // socket, and the answer would never go out.
  const source = req[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let size = 0;
  let timer: NodeJS.Timeout | undefined;
  const late = timeoutMs
    ? new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new BodyRefusedError(408)), timeoutMs);
      })
    : undefined;
  // It can run out between two chunks, with nobody waiting on it.
  late?.catch(() => {});

  try {
    for (;;) {
      const next = source.next();
      const { done, value } = await (late ? Promise.race([next, late]) : next);
      if (done) break;

      const chunk = value as Buffer;
      size += chunk.length;
      if (size > max) throw new BodyRefusedError(413);

      chunks.push(chunk);
    }

    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
  }
}
