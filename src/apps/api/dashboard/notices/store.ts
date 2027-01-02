import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { NOTICE_KINDS, type NoticeKind } from './kinds.js';

// What each person chose of the notices, and what was already told (#1197).

export interface Choices {
  off: NoticeKind[];
  detail: boolean;
  startedAt: string | null;
}

export async function choicesOf(db: Db, login: string): Promise<Choices> {
  const row = await db.selectFrom('notice_people').select(['off', 'detail', 'started_at']).where('login', '=', login).executeTakeFirst();

  return {
    off: NOTICE_KINDS.filter((kind) => row?.off.includes(kind)),
    detail: row?.detail ?? true,
    startedAt: row?.started_at?.toISOString() ?? null,
  };
}

const keep = (db: Db, login: string, values: { off?: string[]; detail?: boolean; started_at?: string | null }) =>
  db
    .insertInto('notice_people')
    .values({ login, ...values })
    .onConflict((oc) => oc.column('login').doUpdateSet(values))
    .execute();

export async function chooseKind(db: Db, login: string, kind: NoticeKind, on: boolean): Promise<void> {
  const { off } = await choicesOf(db, login);
  await keep(db, login, { off: on ? off.filter((one) => one !== kind) : [...new Set([...off, kind])] });
}

export const chooseDetail = async (db: Db, login: string, detail: boolean) => void (await keep(db, login, { detail }));

export const noteStart = async (db: Db, login: string, at: string | null) => void (await keep(db, login, { started_at: at }));

export interface Told {
  key: string;
  status: string;
  tries: number;
}

export async function toldOf(db: Db, login: string, keys: string[]): Promise<Map<string, Told>> {
  if (!keys.length) return new Map();
  const rows = await db.selectFrom('notices').select(['key', 'status', 'tries']).where('login', '=', login).where('key', 'in', keys).execute();

  return new Map(rows.map((row) => [row.key, row]));
}

export async function noteTold(db: Db, login: string, keys: string[], status: 'skipped' | 'sent' | 'failed'): Promise<void> {
  if (!keys.length) return;
  const tries = status === 'skipped' ? 0 : 1;
  await db
    .insertInto('notices')
    .values(keys.map((key) => ({ login, key, status, tries })))
    .onConflict((oc) => oc.columns(['login', 'key']).doUpdateSet({ status, tries: sql<number>`notices.tries + ${tries}` }))
    .execute();
}

// What's looked for is at most a day old: older ones never come back.
export async function pruneNotices(db: Db, days: number): Promise<void> {
  await db
    .deleteFrom('notices')
    .where('created_at', '<', sql<Date>`now() - make_interval(days => ${days})`)
    .execute();
}
