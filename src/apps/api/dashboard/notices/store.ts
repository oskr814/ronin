import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { isTeamKind, NOTICE_KINDS, type NoticeKind } from './kinds.js';
import type { Quiet } from './quiet.js';

// What each person chose of the notices, and what was already told (#1197).

// What of their own work also goes by email: the rest has its own place.
export type OwnMail = 'block' | 'review';

export interface Choices {
  kinds: Record<NoticeKind, boolean>;
  reposOff: string[];
  detail: boolean;
  quiet: Quiet;
  mail: OwnMail[];
  // Since when they're told, on a browser and by email. Null: what there is now isn't news.
  startedAt: string | null;
  mailStartedAt: string | null;
}

const rowOf = (db: Db, login: string) => db.selectFrom('notice_people').selectAll().where('login', '=', login).executeTakeFirst();

export async function choicesOf(db: Db, login: string): Promise<Choices> {
  const row = await rowOf(db, login);
  const on = (kind: NoticeKind) => (isTeamKind(kind) ? (row?.wanted.includes(kind) ?? false) : !row?.off.includes(kind));

  return {
    kinds: Object.fromEntries(NOTICE_KINDS.map((kind) => [kind, on(kind)])) as Record<NoticeKind, boolean>,
    reposOff: row?.repos_off ?? [],
    detail: row?.detail ?? true,
    quiet: { on: row?.quiet ?? true, from: row?.quiet_from ?? '20:00', to: row?.quiet_to ?? '08:00', weekend: row?.quiet_weekend ?? true },
    mail: (row?.mail ?? []) as OwnMail[],
    startedAt: row?.started_at?.toISOString() ?? null,
    mailStartedAt: row?.mail_started_at?.toISOString() ?? null,
  };
}

interface Values {
  off?: string[];
  wanted?: string[];
  repos_off?: string[];
  detail?: boolean;
  quiet?: boolean;
  quiet_from?: string;
  quiet_to?: string;
  quiet_weekend?: boolean;
  mail?: string[];
  started_at?: string | null;
  mail_started_at?: string | null;
}

const keep = (db: Db, login: string, values: Values) =>
  db
    .insertInto('notice_people')
    .values({ login, ...values })
    .onConflict((oc) => oc.column('login').doUpdateSet(values))
    .execute();

const put = (list: string[], one: string, there: boolean) => (there ? [...new Set([...list, one])] : list.filter((had) => had !== one));

export async function chooseKind(db: Db, login: string, kind: NoticeKind, on: boolean): Promise<void> {
  const row = await rowOf(db, login);
  await keep(db, login, isTeamKind(kind) ? { wanted: put(row?.wanted ?? [], kind, on) } : { off: put(row?.off ?? [], kind, !on) });
}

export async function chooseRepo(db: Db, login: string, repo: string, on: boolean): Promise<void> {
  await keep(db, login, { repos_off: put((await rowOf(db, login))?.repos_off ?? [], repo, !on) });
}

// Turned on, only what comes from now on.
export async function chooseOwnMail(db: Db, login: string, kind: OwnMail, on: boolean): Promise<void> {
  const had = (await rowOf(db, login))?.mail ?? [];
  if (had.includes(kind) === on) return;
  await keep(db, login, { mail: put(had, kind, on), ...(on ? { mail_started_at: null } : {}) });
}

export async function chooseQuiet(db: Db, login: string, { on, from, to, weekend }: Partial<Quiet>): Promise<void> {
  const values = {
    ...(on !== undefined ? { quiet: on } : {}),
    ...(from !== undefined ? { quiet_from: from } : {}),
    ...(to !== undefined ? { quiet_to: to } : {}),
    ...(weekend !== undefined ? { quiet_weekend: weekend } : {}),
  };
  if (Object.keys(values).length) await keep(db, login, values);
}

export const chooseDetail = async (db: Db, login: string, detail: boolean) => void (await keep(db, login, { detail }));

export const noteStart = async (db: Db, login: string, at: string | null) => void (await keep(db, login, { started_at: at }));

export const noteMailStart = async (db: Db, login: string, at: string) => void (await keep(db, login, { mail_started_at: at }));

export async function loginsWithMail(db: Db): Promise<string[]> {
  const rows = await db
    .selectFrom('notice_people')
    .select('login')
    .where(sql<boolean>`cardinality(mail) > 0`)
    .orderBy('login')
    .execute();

  return rows.map((row) => row.login);
}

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

// What's looked for is a few days old at most: older ones never come back.
export async function pruneNotices(db: Db, days: number): Promise<void> {
  await db
    .deleteFrom('notices')
    .where('created_at', '<', sql<Date>`now() - make_interval(days => ${days})`)
    .execute();
}
