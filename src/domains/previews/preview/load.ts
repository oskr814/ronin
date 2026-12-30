import { randomUUID } from 'node:crypto';
import type { DataRow } from '@ui/components/conversation/types.js';
import type { DataPiece, PieceHead } from './answer.js';

// A load of data into a preview (#1586), as who tries it sees it: a row for
// each datum, which changes as it goes in. The agent's SQL (write.ts), the
// one kept (data.ts) and what's asked in the chat (adjust.ts) go through it;
// the conversation shows it (domains/chat/preview-talk.ts). It can be cut at any time: what's in
// stays.

export interface FailedPiece {
  piece: DataPiece;
  error: string;
  // Of one that runs several times: how many went in before it failed.
  done?: number;
}

export type PieceRan = { ok: true } | { ok: false; error: string };

// `drop`: the app it was for didn't come up, so none of it counts.
type Cut = 'stop' | 'move' | 'drop';

const whereOf = ({ where, path }: Pick<PieceHead, 'where' | 'path'>): Pick<DataRow, 'where'> =>
  where ? { where: { label: where, ...(path ? { path } : {}) } } : {};

// What went wrong, for who reads it: the database's error, without its prefixes
// and without what the statements before it printed («SET», «INSERT 0 1»).
export const shortError = (error: string): string => {
  const lines = error.split('\n');
  const line = lines.find((l) => /\bERROR(:| \d+ \()/.test(l)) ?? lines[0]!;

  return line.replace(/^(psql:\S*\s*)?(ERROR:\s*|ERROR \d+ \(\w+\)( at line \d+)?:\s*)?/, '').slice(0, 200);
};

// Of a piece that goes by many, the ones that are in.
export const partOf = (piece: DataPiece, done: number): DataPiece => ({ ...piece, what: `${piece.what}: ${done} de ${piece.times}`, times: done });

export class DataLoad {
  rows: DataRow[] = [];
  // The ones that failed for good, by row, to try them again.
  readonly failed: Record<string, FailedPiece> = {};
  // When the first datum was in.
  firstAt: number | null = null;
  // When what's loaded is what the preview had (saved.ts), not something new.
  saved = false;
  cut: Cut | null = null;
  // The seeded records to try with, when nothing else is needed.
  base: string[] = [];
  // What was left to load when it was cut.
  left: string[] = [];
  private readonly abort = new AbortController();
  private readonly prefix = randomUUID().slice(0, 8);
  private made = 0;
  private listener: (() => void) | null = null;

  // One that already ended, with what failed of it, to try that again.
  static of(rows: DataRow[], failed: Record<string, FailedPiece>): DataLoad {
    const load = new DataLoad();
    load.rows = rows;
    Object.assign(load.failed, failed);

    return load;
  }

  // Stops the agent that writes it.
  get signal(): AbortSignal {
    return this.abort.signal;
  }

  onChange(listener: (() => void) | null): void {
    this.listener = listener;
  }

  // It ends with what's in. `move`: what's left goes with what was just asked.
  stop(cut: Cut): void {
    if (this.cut) return;

    this.cut = cut;
    this.abort.abort();
  }

  add(head: PieceHead, state: DataRow['state'] = 'waiting'): string {
    const id = `${this.prefix}-${++this.made}`;
    this.rows.push({ id, what: head.what, state, ...whereOf(head) });
    this.changed();

    return id;
  }

  // The row as its piece says it, which the plan only named.
  name(id: string, head: PieceHead): void {
    this.set(id, { what: head.what, ...whereOf(head), ...(head.times ? { total: head.times, done: head.from ?? 0 } : {}) });
  }

  // One that can't be loaded, whoever tries it.
  impossible(head: Pick<PieceHead, 'what'>, why: string, id = this.add(head)): void {
    this.set(id, { state: 'failed', final: true, ...(why ? { why } : {}) });
  }

  // Back to wait for its SQL, corrected.
  again(id: string): void {
    this.set(id, { state: 'waiting' });
  }

  fail(id: string, failed: FailedPiece): void {
    this.failed[id] = failed;
    this.set(id, { state: 'failed', why: shortError(failed.error) });
  }

  // Runs a piece in its row, as many times as it says. Null when it was cut before anything of it was in.
  async run(id: string, piece: DataPiece, one: (n?: number) => Promise<PieceRan>): Promise<{ piece: DataPiece } | FailedPiece | null> {
    if (this.cut) return null;

    this.name(id, piece);
    this.set(id, { state: 'loading' });
    const { times } = piece;
    if (!times) {
      const ran = await one();
      if (!ran.ok) return { piece, error: ran.error };

      this.done(id);

      return { piece };
    }

    const from = piece.from ?? 0;
    let done = from;
    while (done < times && !this.cut) {
      const ran = await one(done + 1);
      if (!ran.ok) return { piece, error: ran.error, done };

      this.set(id, { done: ++done });
      this.firstAt ??= Date.now();
    }
    if (done === times) {
      this.done(id);

      return { piece };
    }
    if (done === from) return null;

    const part = partOf(piece, done);
    this.name(id, { what: part.what });
    this.done(id);

    return { piece: part };
  }

  // What was prepared in a way that doesn't tell each datum as it goes.
  tell(lines: string[]): void {
    for (const line of lines) this.done(this.add(headOfLine(line)));
  }

  // What an agent that looked into the app left ready, and what it couldn't.
  tellAll({ preparado, noPreparado }: { preparado: string[]; noPreparado: string[] }): void {
    this.tell(preparado);
    for (const line of noPreparado) {
      const [what = line, ...why] = line.split(': ');
      this.impossible({ what }, why.join(': '));
    }
  }

  // Nothing more goes in: what was waiting is what's left.
  end(): void {
    this.left = this.pending().map((r) => r.what);
    this.dropPending();
  }

  pending(): DataRow[] {
    return this.rows.filter((r) => r.state === 'waiting' || r.state === 'loading');
  }

  // What was going to be loaded and won't: it's done some other way.
  dropPending(keep: string[] = []): void {
    const pending = this.pending().filter((r) => !keep.includes(r.id));
    if (!pending.length) return;

    this.rows = this.rows.filter((r) => !pending.includes(r));
    this.changed();
  }

  private done(id: string): void {
    this.firstAt ??= Date.now();
    delete this.failed[id];
    this.rows = this.rows.map((r) => {
      if (r.id !== id) return r;

      const { why: _, ...row } = r;

      return { ...row, state: 'done' };
    });
    this.changed();
  }

  private set(id: string, patch: Partial<DataRow>): void {
    this.rows = this.rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
    this.changed();
  }

  private changed(): void {
    this.listener?.();
  }
}

// A line as pieceLine writes it, «what (screen)».
export function headOfLine(line: string): PieceHead {
  const parts = line.match(/^(.+) \(([^()]+)\)$/);

  return parts ? { what: parts[1]!, where: parts[2]! } : { what: line };
}
