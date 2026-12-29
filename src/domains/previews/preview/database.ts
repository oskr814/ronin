import { host } from '@platform/host/host.js';
import { appComposeFile } from '@domains/runtime/app.js';
import { stackQuery } from '@domains/runtime/services.js';

// The Postgres of a preview's stack (#1586): ronin reads its shape (sheet.ts)
// and runs the data's SQL in it (write.ts), with no agent in between. An app
// with another database, or with more than one, has none here: its data goes
// the long way, through an agent (data.ts).

export interface PreviewDatabase {
  service: string;
  command: string;
}

const IMAGE = /(^|\/)(postgres|postgis|pgvector|timescaledb|timescaledb-ha|supabase\/postgres)(:|@|$)/;

// As its own image takes them. Run by the container's sh, which has them.
const PSQL = 'psql -X -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-${POSTGRES_USER:-postgres}}"';

interface ComposeService {
  image?: string;
  environment?: Record<string, unknown>;
}

export function databaseIn(services: Record<string, ComposeService>): PreviewDatabase | null {
  const found = Object.entries(services).filter(([, s]) => IMAGE.test(s.image ?? '') || (!s.image && s.environment && 'POSTGRES_PASSWORD' in s.environment));

  return found.length === 1 ? { service: found[0]![0], command: PSQL } : null;
}

export async function previewDatabase(dir: string): Promise<PreviewDatabase | null> {
  const file = await appComposeFile(dir);
  if (!file) return null;

  const { services } = JSON.parse(await host().fs.readFile(file, 'utf8')) as { services?: Record<string, ComposeService> };

  return databaseIn(services ?? {});
}

// A query, each row of what it returns a JSON value.
export async function queryRows<T>(dir: string, db: PreviewDatabase, sql: string): Promise<T[]> {
  const { exitCode, output } = await stackQuery(dir, db.service, `${db.command} -q -At`, sql);
  if (exitCode !== 0) throw new Error(`no se pudo leer la base: ${output.slice(-500)}`);

  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

// One piece of data, whole or not at all.
const TIMEOUT = "SET LOCAL statement_timeout = '60s';\n";

// `n`: which one it is, of a piece that runs several times (`:n` in its SQL).
export async function runPiece(dir: string, db: PreviewDatabase, sql: string, n?: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const { exitCode, output } = await stackQuery(dir, db.service, `${db.command} -1`, `${n === undefined ? '' : `\\set n ${n}\n`}${TIMEOUT}${sql}\n`);

  if (exitCode !== 0) return { ok: false, error: output.trim().slice(-800) };

  return changedNothing(sql, output) ? { ok: false, error: 'corrió, pero no cambió ninguna fila: lo que busca no está' } : { ok: true };
}

// Every INSERT, UPDATE and DELETE of it touched no row: what it looked up
// isn't there. Not when it says itself that it may already exist, nor when
// one inside a WITH, which psql doesn't count, may have.
export function changedNothing(sql: string, output: string): boolean {
  if (/\bon\s+conflict\b|\bnot\s+exists\b|\(\s*(insert|update|delete)\b|\bdo\s+\$/i.test(sql)) return false;

  const counts = [...output.matchAll(/^(?:INSERT 0|UPDATE|DELETE|MERGE) (\d+)$/gm)].map((m) => Number(m[1]));

  return counts.length > 0 && counts.every((n) => n === 0);
}
