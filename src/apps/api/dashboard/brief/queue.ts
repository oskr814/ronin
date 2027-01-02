import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { wallClock } from '@platform/config/timezone.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { enqueue } from '@apps/api/jobs/store.js';

// Each brief, and each notice of something urgent, as a job of the queue
// (#961): one for each person and day, or for what's urgent. One that failed,
// or whose process went with the computer, is queued again the same day.

export interface BriefJob {
  // Which one it is: the same in every attempt, and in the message it asks with.
  ref: string;
  workspaceId: string;
  login: string;
  conversation: string;
  // The day it's for, in the team's time zone.
  day: string;
  attempt: number;
  // The morning's: when the one before was asked for.
  since: string | null;
  // What's urgent, when that's what it tells.
  signals?: Array<{ repo: string; facts: string }>;
  // A task at its hour, and which of its runs.
  task?: { id: string; run: string };
}

export const ATTEMPTS = 3;
// After the first failure; twice that after the second.
const WAIT_MS = 5 * 60_000;

export const waitAfter = (attempt: number) => attempt * WAIT_MS;

export async function queueBrief(db: Db, job: BriefJob): Promise<void> {
  await enqueue(db, 'brief', { payload: job, dedupeKey: job.ref });
}

// Whether one of theirs hasn't ended yet.
export async function briefPending(db: Db, workspaceId: string, login: string): Promise<boolean> {
  const row = await db
    .selectFrom('jobs')
    .select('id')
    .where('kind', '=', 'brief')
    .where('status', 'in', ['queued', 'running'])
    .where(sql<string>`payload->>'workspaceId'`, '=', workspaceId)
    .where(sql<string>`payload->>'login'`, '=', login)
    .executeTakeFirst();

  return row !== undefined;
}

interface LastJob {
  status: string;
  conversation: string;
  attempt: number;
  day: string;
}

export async function lastJob(db: Db, ref: string): Promise<LastJob | null> {
  const row = await db
    .selectFrom('jobs')
    .select(['status', 'payload'])
    .where('kind', '=', 'brief')
    .where('dedupe_key', '=', ref)
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!row) return null;
  const { conversation, attempt, day } = row.payload as BriefJob;

  return { status: row.status, conversation, attempt, day };
}

// Whether it failed and goes again: a day's isn't asked for on the next.
export const retriable = ({ status, attempt, day }: Pick<LastJob, 'status' | 'attempt' | 'day'>, now: Date) =>
  (status === 'failed' || status === 'lost') && attempt < ATTEMPTS && day === wallClock(now, config.timezone).day;

// The ones whose last attempt failed, once it's time.
export async function retryBriefs(db: Db, now = new Date()): Promise<string[]> {
  const last = await db
    .selectFrom('jobs')
    .distinctOn('dedupe_key')
    .select(['status', 'payload', 'finished_at'])
    .where('kind', '=', 'brief')
    .where('created_at', '>', sql<Date>`now() - interval '1 day'`)
    .orderBy('dedupe_key')
    .orderBy('id', 'desc')
    .execute();
  const again: string[] = [];
  for (const { status, payload, finished_at } of last) {
    const job = payload as BriefJob;
    if (!retriable({ ...job, status }, now)) continue;
    if (!finished_at || now.getTime() - finished_at.getTime() < waitAfter(job.attempt)) continue;

    await queueBrief(db, { ...job, attempt: job.attempt + 1 });
    again.push(job.login);
  }
  if (again.length) log.info(`planificador: se vuelve a pedir lo que falló para ${again.join(', ')}`);

  return again;
}
