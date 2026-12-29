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

type WriteTask = Extract<PreviewTask, { type: 'write-preview-data' }>;

// The data of a preview, written in one go (#1586): an agent without tools
// gets the shape of the database, the values the code declares and what the
// PR asks for, and answers with SQL. ronin runs it, each piece in a
// transaction of its own: one that fails doesn't take the rest with it, and
// goes back once with its error.

export interface DataPiece {
  // What it leaves, as who tries the preview reads it, and the screen it's seen on.
  what: string;
  where?: string;
  sql: string;
  // Changes or takes away what was there, and adds nothing to the list.
  change?: true;
}

export interface DataAnswer {
  pieces: DataPiece[];
  // What SQL can't leave ready, and why.
  missing: string[];
  // The seeded records to try the PR with, when they're enough.
  base: string[];
  // When adjusting: the lines of the data that no longer hold, and what has
  // to be found out in the app before touching anything.
  gone: string[];
  look?: string;
}

const LISTS = { no: 'missing', base: 'base', quita: 'gone' } as const;
const MARK = /^--[^\S\n]*(dato|cambio|no|base|quita|mirar):[^\S\n]*(.*)$/i;

export function parseDataAnswer(raw: string): DataAnswer {
  const answer: DataAnswer = { pieces: [], missing: [], base: [], gone: [] };
  let piece: { head: string; change: boolean; lines: string[] } | null = null;
  const close = () => {
    if (!piece) return;
    const [what, where] = piece.head.split(/\s+\|\s+/);
    const sql = piece.lines.join('\n').trim();
    if (sql)
      answer.pieces.push({ what: what!.trim(), ...(where?.trim() ? { where: where.trim() } : {}), sql, ...(piece.change ? { change: true as const } : {}) });
    piece = null;
  };

  for (const line of raw.split('\n')) {
    if (/^\s*```/.test(line)) continue;

    const mark = line.trim().match(MARK);
    if (!mark) {
      piece?.lines.push(line);
      continue;
    }

    close();
    const text = mark[2]!.trim();
    const kind = mark[1]!.toLowerCase();
    if (kind === 'dato' || kind === 'cambio') piece = { head: text, change: kind === 'cambio', lines: [] };
    else if (kind === 'mirar') answer.look = text;
    else if (text) answer[LISTS[kind as keyof typeof LISTS]].push(text);
  }
  close();

  const said = answer.pieces.length + answer.missing.length + answer.base.length + answer.gone.length > 0 || answer.look !== undefined;
  if (!said && !/^\s*--\s*nada\b/im.test(raw)) throw new Error(`la respuesta no trae datos: ${raw.trim().slice(0, 120)}`);

  return answer;
}

export const pieceLine = (piece: Pick<DataPiece, 'what' | 'where'>) => (piece.where ? `${piece.what} (${piece.where})` : piece.what);

export interface FailedPiece {
  piece: DataPiece;
  error: string;
}

export async function runPieces(dir: string, db: PreviewDatabase, pieces: DataPiece[]): Promise<{ done: DataPiece[]; failed: FailedPiece[] }> {
  const done: DataPiece[] = [];
  const failed: FailedPiece[] = [];
  for (const piece of pieces) {
    const ran = await runPiece(dir, db, piece.sql);
    if (ran.ok) done.push(piece);
    else failed.push({ piece, error: ran.error });
  }

  return { done, failed };
}

// The app's environment, from its manifest: a tenant or a user fixed there
// is where the data has to be. Never what a name says is a secret.
const SECRET = /PASS|SECRET|TOKEN|KEY|CREDENTIAL|DSN|DATABASE_URL/i;

export function appSettings(app: Pick<AppSession['app'], 'steps' | 'seed'>): string[] {
  const all = [...app.steps, ...(app.seed ? [app.seed] : [])].flatMap((step) => ('env' in step && step.env ? Object.entries(step.env) : []));

  return [...new Set(all.filter(([name]) => !SECRET.test(name)).map(([name, value]) => `${name}=${value}`))];
}

export interface Written {
  data: ReadyData;
  pieces: DataPiece[];
  gone: string[];
}

// Null when the database can't be told in a sheet, or something has to be
// looked at in the app first: the long way, then.
export async function writeData(opts: {
  prNumber: number;
  pr: Pick<PreviewChange, 'title' | 'base' | 'headSha'>;
  // Its description, as the agent reads it.
  body: string;
  session: AppSession;
  db: PreviewDatabase;
  instruction?: string;
  // What failed of the SQL kept for this PR, to put it right.
  failed?: FailedPiece[];
  // Asked of the data it already has.
  adjust?: WriteTask['adjust'];
  knowledge?: WriteTask['knowledge'];
}): Promise<Written | null> {
  const { prNumber, pr, session, db } = opts;
  const { app, dir } = session;
  const settings = appSettings(app);
  const sheet = await databaseSheet(dir, db, [opts.body, opts.instruction ?? '', opts.adjust?.request ?? '', ...settings].join('\n'));
  if (!sheet) return null;

  const code = await codeValues(pr.headSha, app.path, await prFiles(pr));
  const ask = async (retry?: { written: string; failed: FailedPiece[] }) =>
    withOutputDir(prNumber, 'data', async (outputDir) =>
      runAgentTask(
        previewTask({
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
      ),
    );

  const raw = await ask(opts.failed?.length ? { written: '', failed: opts.failed } : undefined);
  const answer = parseDataAnswer(raw);
  if (answer.look !== undefined) return null;

  const { done, failed } = await runPieces(dir, db, answer.pieces);
  let lost = failed;
  if (failed.length) {
    log.info(`preview pull request #${prNumber}: fallaron ${failed.length} de ${answer.pieces.length} datos, se corrigen`);
    try {
      const again = await runPieces(dir, db, parseDataAnswer(await ask({ written: raw, failed })).pieces);
      done.push(...again.done);
      lost = again.failed;
    } catch (error) {
      log.error(`preview pull request #${prNumber}: no se pudieron corregir los datos que fallaron`, error);
    }
  }

  const noPreparado = [...answer.missing, ...lost.map(({ piece, error }) => `${piece.what}: ${error.split('\n')[0]!.slice(0, 200)}`)];

  const preparado = done.filter((piece) => !piece.change).map(pieceLine);

  return { data: { preparado, noPreparado, ...(answer.base.length ? { base: answer.base } : {}) }, pieces: done, gone: answer.gone };
}
