import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { addDays, wallClock } from '@platform/config/timezone.js';

// The morning's brief (#961), each person's own in a workspace: off until
// they turn it on, at their hour, from Monday to Friday, in a conversation of theirs.

export interface Brief {
  workspaceId: string;
  login: string;
  enabled: boolean;
  dismissed: boolean;
  // HH:MM, in the team's time zone.
  at: string;
  conversationId: string | null;
  lastDay: string | null;
  lastAt: string | null;
}

// What a brief's message has in its `event`: its turn only reads and proposes.
export const BRIEF_EVENT = 'brief';

export const isBrief = (m: { event?: { code: string } | null }) => m.event?.code === BRIEF_EVENT;

export const DEFAULT_AT = '08:00';

type Row = {
  workspace_id: string;
  login: string;
  enabled: boolean;
  dismissed: boolean;
  at: string;
  conversation_id: string | null;
  last_day: string | null;
  last_at: Date | null;
};

const toBrief = (row: Row): Brief => ({
  workspaceId: String(row.workspace_id),
  login: row.login,
  enabled: row.enabled,
  dismissed: row.dismissed,
  at: row.at,
  conversationId: row.conversation_id,
  lastDay: row.last_day,
  lastAt: row.last_at?.toISOString() ?? null,
});

export async function getBrief(db: Db, workspaceId: string, login: string): Promise<Brief | null> {
  const row = await db.selectFrom('briefs').selectAll().where('workspace_id', '=', workspaceId).where('login', '=', login).executeTakeFirst();

  return row ? toBrief(row) : null;
}

const minutesOf = (at: string) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3));

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

const works = (day: string) => weekday(day) !== 0 && weekday(day) !== 6;

// Whether today's hour has come, on a working day, and it wasn't asked for yet.
export function briefDue(brief: Pick<Brief, 'at' | 'lastDay'>, now: Date, timezone: string): string | null {
  const { day, minutes } = wallClock(now, timezone);

  return works(day) && brief.lastDay !== day && minutes >= minutesOf(brief.at) ? day : null;
}

// The day of the next one.
export function nextBrief(brief: Pick<Brief, 'at' | 'lastDay'>, now: Date, timezone: string): string {
  const { day: today } = wallClock(now, timezone);
  let day = brief.lastDay === today ? addDays(today, 1) : today;
  while (!works(day)) day = addDays(day, 1);

  return day;
}

export interface BriefPatch {
  enabled?: boolean;
  dismissed?: boolean;
  at?: string;
}

// Turned on, or moved to an hour that's gone by, it starts on the next day, not at once.
export async function saveBrief(db: Db, workspaceId: string, login: string, patch: BriefPatch, now: Date, timezone: string): Promise<Brief> {
  const had = await getBrief(db, workspaceId, login);
  const at = patch.at ?? had?.at ?? DEFAULT_AT;
  const starts = patch.at !== undefined || (patch.enabled === true && !had?.enabled);
  const gone = starts ? briefDue({ at, lastDay: had?.lastDay ?? null }, now, timezone) : null;
  const set = {
    at,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.dismissed !== undefined ? { dismissed: patch.dismissed } : {}),
    ...(gone ? { last_day: gone } : {}),
  };
  const row = await db
    .insertInto('briefs')
    .values({ workspace_id: workspaceId, login, ...set })
    .onConflict((oc) => oc.columns(['workspace_id', 'login']).doUpdateSet(set))
    .returningAll()
    .executeTakeFirstOrThrow();

  return toBrief(row);
}

export async function keepConversation(db: Db, brief: Pick<Brief, 'workspaceId' | 'login'>, conversation: string): Promise<void> {
  await db
    .updateTable('briefs')
    .set({ conversation_id: conversation })
    .where('workspace_id', '=', brief.workspaceId)
    .where('login', '=', brief.login)
    .execute();
}

export async function enabledBriefs(db: Db): Promise<Brief[]> {
  return (await db.selectFrom('briefs').selectAll().where('enabled', '=', true).orderBy('workspace_id').orderBy('login').execute()).map(toBrief);
}

// The day's, for whoever takes it first. `sent`: it's asked for, not only skipped.
export async function takeDay(db: Db, brief: Pick<Brief, 'workspaceId' | 'login'>, day: string, sent: boolean): Promise<boolean> {
  const row = await db
    .updateTable('briefs')
    .set({ last_day: day, ...(sent ? { last_at: sql<string>`now()` } : {}) })
    .where('workspace_id', '=', brief.workspaceId)
    .where('login', '=', brief.login)
    .where('enabled', '=', true)
    .where((eb) => eb.or([eb('last_day', 'is', null), eb('last_day', '!=', day)]))
    .returning('login')
    .executeTakeFirst();

  return row !== undefined;
}

// Whether a conversation is where somebody gets theirs.
export async function isBriefConversation(db: Db, conversation: string): Promise<boolean> {
  return (await db.selectFrom('briefs').select('login').where('conversation_id', '=', conversation).executeTakeFirst()) !== undefined;
}
