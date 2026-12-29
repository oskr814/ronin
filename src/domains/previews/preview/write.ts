import { runAgentTask } from '@platform/agents/agent-task.js';
import { log } from '@platform/logger.js';
import type { AppSession } from '@domains/runtime/types.js';
import { previewTask, type PreviewTask } from '../prompts.js';
import type { PreviewChange } from './change.js';
import { codeValues } from './code-values.js';
import { runPiece, type PreviewDatabase } from './database.js';
import { prFiles } from './manifest.js';
import { withOutputDir } from './output.js';
import type { ReadyData } from './saved.js';
import { databaseSheet } from './sheet.js';
import { parseDataAnswer, pieceLine, readAnswer, type DataAnswer, type DataPiece, type PieceHead } from './answer.js';
import { partOf, shortError, type DataLoad, type FailedPiece, type PieceRan } from './load.js';

type WriteTask = Extract<PreviewTask, { type: 'write-preview-data' }>;

// The data of a preview, written in one go (#1586): an agent without tools
// gets the shape of the database, the values the code declares and what the
// PR asks for, and answers with SQL. ronin runs it as it's written, each
// piece in a transaction of its own: one that fails doesn't take the rest
// with it, and goes back once with its error.

// The app's environment, from its manifest: a tenant or a user fixed there
// is where the data has to be. Never what a name says is a secret.
const SECRET = /PASS|SECRET|TOKEN|KEY|CREDENTIAL|DSN|DATABASE_URL/i;

export function appSettings(app: Pick<AppSession['app'], 'steps' | 'seed'>): string[] {
  const all = [...app.steps, ...(app.seed ? [app.seed] : [])].flatMap((step) => ('env' in step && step.env ? Object.entries(step.env) : []));

  return [...new Set(all.filter(([name]) => !SECRET.test(name)).map(([name, value]) => `${name}=${value}`))];
}

export interface Written {
  data: ReadyData;
  // What ran, in order: what's kept to run it again.
  pieces: DataPiece[];
  gone: string[];
}

// A piece that failed, with its row in the load.
export type FailedRow = FailedPiece & { id: string };

// `failed`: what it was, when it goes in corrected.
interface Row {
  id: string;
  failed?: FailedPiece;
}

// The pieces of an answer, each run as soon as it's whole while the rest is
// still being written. `rows`: the ones that wait for them already.
class Pieces {
  readonly done: DataPiece[] = [];
  readonly failed: FailedRow[] = [];
  private taken = 0;
  private planned = 0;
  // The row of the piece being written.
  private open: Row | null = null;
  private queue = Promise.resolve();

  constructor(
    private load: DataLoad,
    private run: (sql: string, n?: number) => Promise<PieceRan>,
    private rows: Array<Row & { what: string }> = [],
    // What's in already: written again, it doesn't go in twice.
    private there: ReadonlySet<string> = new Set(),
  ) {}

  // What it wrote so far, up to its last whole line.
  read(text: string): void {
    const { answer, open } = readAnswer(text.slice(0, text.lastIndexOf('\n') + 1));
    this.take(answer);
    if (open && !this.there.has(open.what)) this.open ??= this.rowOf(open);
  }

  async end(answer: DataAnswer): Promise<void> {
    this.take(answer);
    await this.settled();
  }

  settled(): Promise<void> {
    return this.queue;
  }

  private take(answer: DataAnswer): void {
    for (const what of answer.plan.slice(this.planned)) this.rows.push({ id: this.load.add({ what }), what });
    this.planned = Math.max(this.planned, answer.plan.length);

    for (const piece of answer.pieces.slice(this.taken)) {
      if (this.there.has(piece.what)) continue;

      const row = this.open ?? this.rowOf(piece);
      this.open = null;
      this.queue = this.queue.then(() => this.runOne(row, piece));
    }
    this.taken = Math.max(this.taken, answer.pieces.length);
  }

  // The row that waits for this piece: the one that names it, or the next.
  private rowOf(head: PieceHead): Row {
    const named = this.rows.findIndex((r) => r.what === head.what);
    const [row] = this.rows.splice(Math.max(named, 0), 1);

    return row ?? { id: this.load.add(head) };
  }

  private async runOne({ id, failed }: Row, piece: DataPiece): Promise<void> {
    const ran = await this.load.run(id, goingOn(piece, failed), this.runOf(piece));
    if (!ran) return;

    if (!('error' in ran)) this.done.push(ran.piece);
    else {
      if (ran.done && ran.done > (ran.piece.from ?? 0)) this.done.push({ ...ran.piece, times: ran.done });
      this.failed.push({ ...ran, id });
      this.load.again(id);
    }
  }

  private runOf = (piece: DataPiece) => (n?: number) => this.run(piece.sql, n);
}

// One corrected, of those that go by many: it goes on after the ones that are in.
function goingOn(piece: DataPiece, failed?: FailedPiece): DataPiece {
  const times = piece.times ?? (/:'?n\b/.test(piece.sql) ? failed?.piece.times : undefined);
  if (!times) return piece;

  return { ...piece, times, ...(failed?.done ? { from: failed.done } : {}) };
}

export interface WriteOptions {
  prNumber: number;
  pr: Pick<PreviewChange, 'title' | 'base' | 'headSha'>;
  // Its description, as the agent reads it.
  body: string;
  // Where it runs: the app may still be coming up.
  session: Pick<AppSession, 'dir' | 'app' | 'appName'>;
  db: PreviewDatabase;
  // Who's trying the preview sees it go in here.
  load: DataLoad;
  instruction?: string;
  // What failed of the SQL kept for this PR, to put it right.
  failed?: FailedRow[];
  // Asked of the data it already has.
  adjust?: WriteTask['adjust'];
  knowledge?: WriteTask['knowledge'];
}

// Null when the database can't be told in a sheet, or something has to be
// looked at in the app first: the long way, then.
export async function writeData(opts: WriteOptions): Promise<Written | null> {
  const { prNumber, load, session, db } = opts;
  const ask = await asker(opts);
  if (!ask) return null;

  const run = (sql: string, n?: number) => runPiece(session.dir, db, sql, n);
  const first = new Pieces(load, run, waitingFor(load, opts.failed));
  const wrote = await answered(ask, first, load, opts.failed?.length ? { written: '', failed: withoutRows(opts.failed) } : undefined);
  if (wrote.error && !first.done.length && !load.cut) throw wrote.error;

  const { answer } = wrote;
  if (answer.look !== undefined) {
    load.dropPending(opts.failed?.map((f) => f.id));

    return null;
  }

  const lost = first.failed.length && !load.cut && !wrote.error ? await corrected(ask, first, load, run, wrote.raw, prNumber) : first.failed;
  load.base.push(...answer.base);
  const unwritten = wrote.error ? load.pending().map((r) => r.what) : [];
  if (!load.cut) {
    for (const { id, ...failed } of lost) load.fail(id, failed);
    if (wrote.error) for (const row of load.pending()) load.impossible(row, shortError(wrote.error.message), row.id);
    else load.dropPending();
    for (const line of answer.missing) load.impossible(...lineOf(line));
  }

  const why = wrote.error && shortError(wrote.error.message);
  const noPreparado = load.cut
    ? []
    : [...answer.missing, ...lost.map(({ piece, error }) => `${piece.what}: ${shortError(error)}`), ...unwritten.map((what) => `${what}: ${why}`)];
  const pieces = first.done.map((piece) => {
    const half = lost.find((f) => f.done && f.piece.what === piece.what);

    return half ? { ...piece, what: partOf(half.piece, half.done!).what } : piece;
  });

  return { data: { preparado: linesOf(pieces), noPreparado, ...(answer.base.length ? { base: answer.base } : {}) }, pieces, gone: answer.gone };
}

// What they leave, once each: one that went on after being corrected is the same datum.
const linesOf = (pieces: DataPiece[]) =>
  pieces.filter((p, i) => !p.change && !pieces.slice(i + 1).some((next) => next.from && next.what === p.what)).map(pieceLine);

const lineOf = (line: string): [{ what: string }, string] => {
  const [what = line, ...why] = line.split(': ');

  return [{ what }, why.join(': ')];
};

function waitingFor(load: DataLoad, failed: FailedRow[] = []): Array<Row & { what: string }> {
  return failed.map(({ id, ...f }) => {
    load.again(id);

    return { id, what: f.piece.what, failed: f };
  });
}

const withoutRows = (failed: FailedRow[]): FailedPiece[] => failed.map(({ id: _, ...f }) => f);

interface Wrote {
  raw: string;
  answer: DataAnswer;
  error?: Error;
}

type Retry = { written: string; failed: FailedPiece[] };
type Ask = (onText: (text: string) => void, retry?: Retry) => Promise<string>;

// An answer, run as it's written. Cut, or gone wrong halfway, it's what it
// had written whole: that's in the database already.
async function answered(ask: Ask, pieces: Pieces, load: DataLoad, retry?: Retry): Promise<Wrote> {
  let soFar = '';
  try {
    const raw = await ask((text) => {
      soFar = text;
      pieces.read(text);
    }, retry);
    const answer = parseDataAnswer(raw);
    await pieces.end(answer);

    return { raw, answer };
  } catch (error) {
    await pieces.settled();
    const { answer } = readAnswer(soFar);

    return { raw: soFar, answer, ...(load.cut ? {} : { error: error as Error }) };
  }
}

// What failed goes back once, with its error. The ones that still fail.
async function corrected(ask: Ask, first: Pieces, load: DataLoad, run: ConstructorParameters<typeof Pieces>[1], raw: string, prNumber: number) {
  log.info(`preview pull request #${prNumber}: fallaron ${first.failed.length} datos, se corrigen`);
  const again = new Pieces(
    load,
    run,
    waitingFor(load, first.failed),
    new Set(first.done.filter((p) => !first.failed.some((f) => f.piece.what === p.what)).map((p) => p.what)),
  );
  const { error } = await answered(ask, again, load, { written: raw, failed: withoutRows(first.failed) });
  if (error) log.error(`preview pull request #${prNumber}: no se pudieron corregir los datos que fallaron`, error);
  first.done.push(...again.done);

  // One it didn't write again stays as it failed.
  const settled = new Set([...load.rows.filter((r) => r.state === 'done').map((r) => r.id), ...again.failed.map((f) => f.id)]);

  return [...first.failed.filter((f) => !settled.has(f.id)), ...again.failed];
}

async function asker(opts: WriteOptions): Promise<Ask | null> {
  const { prNumber, pr, session, load } = opts;
  const { app, dir } = session;
  const settings = appSettings(app);
  const sheet = await databaseSheet(dir, opts.db, [opts.body, opts.instruction ?? '', opts.adjust?.request ?? '', ...settings].join('\n'));
  if (!sheet) return null;

  const code = await codeValues(pr.headSha, app.path, await prFiles(pr));

  return (onText, retry) =>
    withOutputDir(prNumber, 'data', async (outputDir) =>
      runAgentTask({
        ...previewTask({
          type: 'write-preview-data',
          prNumber,
          checkoutDir: dir,
          outputDir,
          appName: session.appName,
          title: pr.title,
          body: opts.body,
          ...(opts.instruction ? { instruction: opts.instruction } : {}),
          ...(opts.adjust ? { adjust: opts.adjust } : {}),
          ...(opts.knowledge ? { knowledge: opts.knowledge } : {}),
          users: app.users,
          settings,
          sheet,
          code,
          ...(retry ? { retry } : {}),
        }),
        onText,
        signal: load.signal,
      }),
    );
}
