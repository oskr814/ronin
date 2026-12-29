import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { stackQuery } from '@domains/runtime/services.js';
import type { PreviewData } from '../types.js';
import { runPiece, type PreviewDatabase } from './database.js';
import { testSteps } from './script.js';

// The SQL of a PR's data, in ronin's own database (#1586): what write.ts
// wrote, and what the chat or an agent changed afterwards, in order.
// Bringing the preview up from scratch runs it again, without an agent. It
// never goes in the PR's description, which some repositories keep in the
// commit of the merge.

export interface SavedEntry {
  // Not on what the chat ran, which says nothing of it.
  what?: string;
  where?: string;
  sql: string;
  // As it was run, when it wasn't by ronin itself.
  via?: { service: string; command: string; oneOff: boolean };
}

export type ReadyData = Exclude<PreviewData, { error: string }>;

export interface SavedData {
  // Empty: no testing steps asked for it, only someone in the chat.
  stepsHash: string;
  instruction: string | null;
  entries: SavedEntry[];
  data: ReadyData;
}

const EMPTY: ReadyData = { preparado: [], noPreparado: [] };
const repo = () => activeRepo().productRepo;

export const stepsHash = (body: string): string =>
  createHash('sha256')
    .update((testSteps(body) ?? '').replace(/\s+/g, ' ').trim())
    .digest('hex')
    .slice(0, 16);

export async function savedData(prNumber: number, app: string): Promise<SavedData | null> {
  const row = await getDb()
    ?.selectFrom('preview_data')
    .select(['steps_hash', 'instruction', 'entries', 'data'])
    .where('repo', '=', repo())
    .where('pr', '=', prNumber)
    .where('app', '=', app)
    .executeTakeFirst();

  return row ? { stepsHash: row.steps_hash, instruction: row.instruction, entries: row.entries as SavedEntry[], data: row.data as ReadyData } : null;
}

// Whether what's saved is what the preview needs now: written for the same
// steps, and nobody asks for something else.
export function stillServes(saved: SavedData, now: { stepsHash: string; seedOnly: boolean; instruction?: string }): boolean {
  if (now.instruction?.trim() && now.instruction.trim() !== saved.instruction) return false;

  return saved.stepsHash ? saved.stepsHash === now.stepsHash : now.seedOnly;
}

export async function saveData(prNumber: number, app: string, saved: SavedData): Promise<void> {
  const values = {
    steps_hash: saved.stepsHash,
    instruction: saved.instruction,
    entries: JSON.stringify(saved.entries),
    data: JSON.stringify(saved.data),
    changed_at: sql`now()`,
  };
  await getDb()
    ?.insertInto('preview_data')
    .values({ repo: repo(), pr: prNumber, app, ...values } as never)
    .onConflict((oc) => oc.columns(['repo', 'pr', 'app']).doUpdateSet(values as never))
    .execute();
}

// What changed afterwards, on top. `data`: how the data is now, when it's
// known. Never throws: the preview already has it.
export async function addToSaved(prNumber: number, app: string, entries: SavedEntry[], data?: ReadyData): Promise<void> {
  if (entries.length === 0 && !data) return;

  const added = JSON.stringify(entries);
  try {
    await getDb()
      ?.insertInto('preview_data')
      .values({ repo: repo(), pr: prNumber, app, steps_hash: '', instruction: null, entries: added, data: JSON.stringify(data ?? EMPTY) })
      .onConflict((oc) =>
        oc.columns(['repo', 'pr', 'app']).doUpdateSet({
          entries: sql`preview_data.entries || ${added}::jsonb`,
          ...(data ? { data: JSON.stringify(data) } : {}),
          changed_at: sql`now()`,
        } as never),
      )
      .execute();
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo guardar el SQL de sus datos`, error);
  }
}

// A PR merged or closed needs its data no more. `open`: which of these are.
export async function savedDataPrs(): Promise<number[]> {
  const rows = await getDb()?.selectFrom('preview_data').select('pr').distinct().where('repo', '=', repo()).execute();

  return (rows ?? []).map((r) => r.pr);
}

export async function dropSavedData(prNumbers: number[]): Promise<void> {
  if (prNumbers.length === 0) return;

  await getDb()?.deleteFrom('preview_data').where('repo', '=', repo()).where('pr', 'in', prNumbers).execute();
}

const CLIENT = /\b(psql|mysql|mariadb|sqlite3)\b/;
const WRITES =
  /\b(insert\s+into|update\s+[^;]*?\bset\b|delete\s+from|merge\s+into|truncate|alter\s+\w+|create\s+\w+|drop\s+\w+|copy\s+[^;]*?\bfrom\b|setval\s*\(|nextval\s*\(|call\s+\w|do\s+\$)/i;

// The SQL of a command run in the stack, when it changed something.
export function writtenBy(input: { service: string; command: string; oneOff: boolean; stdin?: string }): SavedEntry | null {
  const { service, command, oneOff, stdin = '' } = input;
  const text = `${command}\n${stdin}`.replace(/--[^\S\n].*$/gm, '');
  if (!CLIENT.test(command) || !WRITES.test(text)) return null;
  if (/\brollback\b/i.test(text) && !/\bcommit\b/i.test(text)) return null;

  return { sql: stdin, via: { service, command, oneOff } };
}

export async function replay(
  dir: string,
  db: PreviewDatabase | null,
  entries: SavedEntry[],
): Promise<{ done: SavedEntry[]; failed: Array<{ entry: SavedEntry; error: string }> }> {
  const done: SavedEntry[] = [];
  const failed: Array<{ entry: SavedEntry; error: string }> = [];
  for (const entry of entries) {
    const ran = await runEntry(dir, db, entry);
    if (ran.ok) done.push(entry);
    else failed.push({ entry, error: ran.error });
  }

  return { done, failed };
}

async function runEntry(dir: string, db: PreviewDatabase | null, entry: SavedEntry): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!entry.via) return db ? runPiece(dir, db, entry.sql) : { ok: false, error: 'la aplicación ya no tiene esa base de datos' };

  const { service, command, oneOff } = entry.via;
  const { exitCode, output } = await stackQuery(dir, service, command, entry.sql, oneOff);

  return exitCode === 0 ? { ok: true } : { ok: false, error: output.trim().slice(-800) };
}
