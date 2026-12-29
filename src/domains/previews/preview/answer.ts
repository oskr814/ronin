// The answer of the agent that writes a preview's data (write.ts): SQL in
// pieces, each under a mark that says what it leaves. Read as it's written:
// a piece is whole once the next mark begins.

export interface DataPiece {
  // What it leaves, as who tries the preview reads it, and the screen it's seen on.
  what: string;
  where?: string;
  // That screen's, in the app.
  path?: string;
  // Of the ones that go by many: how many times its SQL runs, with `:n` counting.
  times?: number;
  // And how many of those were in before it: the count goes on from there.
  from?: number;
  sql: string;
  // Changes or takes away what was there, and adds nothing to the list.
  change?: true;
}

export type PieceHead = Omit<DataPiece, 'sql'>;

export interface DataAnswer {
  // What it says it will leave, before writing any of it.
  plan: string[];
  pieces: DataPiece[];
  // What SQL can't leave ready, and why.
  missing: string[];
  // The seeded records to try the PR with, when they're enough.
  base: string[];
  // When adjusting: the lines of the data that no longer hold, and what has
  // to be found out in the app before touching anything.
  gone: string[];
  look?: string;
  // It says the base data is enough.
  nothing?: true;
}

const LISTS = { no: 'missing', base: 'base', quita: 'gone' } as const;
const MARK = /^--[^\S\n]*(van|dato|cambio|veces|no|base|quita|mirar):[^\S\n]*(.*)$/i;
const NOTHING = /^--\s*nada\b/i;
export const MAX_TIMES = 50;

function headOf(text: string, change: boolean): PieceHead {
  const [what = '', where, path] = text.split(/\s+\|\s+/).map((part) => part.trim());

  return {
    what,
    ...(where ? { where } : {}),
    // Its own path: never another site.
    ...(path && /^\/(?![/\\])\S*$/.test(path) ? { path } : {}),
    ...(change ? { change: true as const } : {}),
  };
}

// `open`: the piece still being written, when the text isn't all of it.
export function readAnswer(raw: string): { answer: DataAnswer; open: DataPiece | null } {
  const answer: DataAnswer = { plan: [], pieces: [], missing: [], base: [], gone: [] };
  let piece: { head: PieceHead; lines: string[] } | null = null;
  const written = (): DataPiece | null => piece && { ...piece.head, sql: piece.lines.join('\n').trim() };
  const close = () => {
    const whole = written();
    if (whole?.sql) answer.pieces.push(whole);
    piece = null;
  };

  for (const line of raw.split('\n')) {
    if (/^\s*```/.test(line)) continue;

    const mark = line.trim().match(MARK);
    if (!mark) {
      if (NOTHING.test(line.trim())) answer.nothing = true;
      piece?.lines.push(line);
      continue;
    }

    const kind = mark[1]!.toLowerCase();
    const text = mark[2]!.trim();
    if (kind === 'veces') {
      const times = Math.min(Number.parseInt(text, 10) || 1, MAX_TIMES);
      if (piece && times > 1) piece.head.times = times;
      continue;
    }

    close();
    if (kind === 'dato' || kind === 'cambio') piece = { head: headOf(text, kind === 'cambio'), lines: [] };
    else if (kind === 'mirar') answer.look = text;
    else if (kind === 'van') answer.plan.push(headOf(text, false).what);
    else if (text) answer[LISTS[kind as keyof typeof LISTS]].push(kind === 'no' ? text.replace(/\s+\|\s+/, ': ') : text);
  }

  return { answer, open: written() };
}

export function parseDataAnswer(raw: string): DataAnswer {
  const { answer, open } = readAnswer(raw);
  if (open?.sql) answer.pieces.push(open);

  const said = answer.pieces.length + answer.missing.length + answer.base.length + answer.gone.length > 0 || answer.look !== undefined || answer.nothing;
  if (!said) throw new Error(`la respuesta no trae datos: ${raw.trim().slice(0, 120)}`);

  return answer;
}

export const pieceLine = (piece: Pick<DataPiece, 'what' | 'where'>) => (piece.where ? `${piece.what} (${piece.where})` : piece.what);
