import { sql } from 'kysely';
import { addDays, wallClock } from '@platform/config/timezone.js';
import type { Db } from '@platform/db/db.js';

// What a person asks for at its hour (#961): only theirs, done with what they
// see, and answered where their brief is. And each time it ran.
//
//   queued ──> running ─┬─> found | none
//                       └─> failed | stopped

export type Tell = 'found' | 'always' | 'never';
export const TELLS = ['found', 'always', 'never'] as const;

export interface TaskText {
  title: string;
  ask: string;
  // 1, Monday, to 7.
  days: number[];
  // HH:MM, in the team's time zone.
  at: string;
  repo: string | null;
  // Whether it may propose issues; otherwise it only says.
  proposes: boolean;
  tell: Tell;
  mail: boolean;
  enabled: boolean;
}

export interface BriefTask extends TaskText {
  id: string;
  workspaceId: string;
  login: string;
  lastDay: string | null;
}

export type RunStatus = 'queued' | 'running' | 'found' | 'none' | 'failed' | 'stopped';

export interface TaskRun {
  id: string;
  taskId: string;
  status: RunStatus;
  summary: string | null;
  messageN: number | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export const MAX_TASKS = 20;
const OPEN: RunStatus[] = ['queued', 'running'];

type Row = {
  id: string;
  workspace_id: string;
  login: string;
  title: string;
  ask: string;
  days: number[];
  at: string;
  repo: string | null;
  proposes: boolean;
  tell: string;
  mail: boolean;
  enabled: boolean;
  last_day: string | null;
};
type RunRow = {
  id: string;
  task_id: string;
  status: string;
  summary: string | null;
  message_n: number | null;
  created_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
};

const toTask = ({ workspace_id, last_day, tell, ...row }: Row): BriefTask => ({
  id: row.id,
  workspaceId: String(workspace_id),
  login: row.login,
  title: row.title,
  ask: row.ask,
  days: row.days,
  at: row.at,
  repo: row.repo,
  proposes: row.proposes,
  tell: tell as Tell,
  mail: row.mail,
  enabled: row.enabled,
  lastDay: last_day,
});

const toRun = (row: RunRow): TaskRun => ({
  id: row.id,
  taskId: row.task_id,
  status: row.status as RunStatus,
  summary: row.summary,
  messageN: row.message_n,
  createdAt: row.created_at.toISOString(),
  startedAt: row.started_at?.toISOString() ?? null,
  endedAt: row.ended_at?.toISOString() ?? null,
});

const minutesOf = (at: string) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3));
const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

// The last day its hour has come, at `now`.
export function lastDue({ days, at }: Pick<TaskText, 'days' | 'at'>, now: Date, timezone: string): string | null {
  const { day: today, minutes } = wallClock(now, timezone);
  for (let back = minutes >= minutesOf(at) ? 0 : 1; back <= 7; back++) {
    const day = addDays(today, -back);
    if (days.includes(weekdayOf(day))) return day;
  }

  return null;
}

// Whether it's due: what was missed (the computer slept) is done once, not once for each time.
export function taskDue(task: BriefTask, now: Date, timezone: string): string | null {
  const day = task.enabled ? lastDue(task, now, timezone) : null;

  return day && (!task.lastDay || day > task.lastDay) ? day : null;
}

export function nextDue(task: BriefTask, now: Date, timezone: string): string | null {
  if (!task.enabled) return null;
  const { day: today } = wallClock(now, timezone);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = addDays(today, ahead);
    if (task.days.includes(weekdayOf(day)) && (!task.lastDay || day > task.lastDay)) return day;
  }

  return null;
}

export async function tasksOf(db: Db, workspaceId: string, login: string): Promise<BriefTask[]> {
  const rows = await db
    .selectFrom('brief_tasks')
    .selectAll()
    .where('workspace_id', '=', workspaceId)
    .where('login', '=', login)
    .orderBy('created_at')
    .orderBy('id')
    .execute();

  return rows.map(toTask);
}

export async function enabledTasks(db: Db): Promise<BriefTask[]> {
  return (await db.selectFrom('brief_tasks').selectAll().where('enabled', '=', true).orderBy('created_at').orderBy('id').execute()).map(toTask);
}

export async function getTask(db: Db, id: string): Promise<BriefTask | null> {
  const row = await db.selectFrom('brief_tasks').selectAll().where('id', '=', id).executeTakeFirst();

  return row ? toTask(row) : null;
}

// Made or moved to an hour that's gone by, it starts with the next one.
export async function addTask(db: Db, workspaceId: string, login: string, text: TaskText, now: Date, timezone: string): Promise<BriefTask> {
  const row = await db
    .insertInto('brief_tasks')
    .values({ ...text, workspace_id: workspaceId, login, last_day: lastDue(text, now, timezone) })
    .returningAll()
    .executeTakeFirstOrThrow();

  return toTask(row);
}

export async function editTask(db: Db, had: BriefTask, patch: Partial<TaskText>, now: Date, timezone: string): Promise<BriefTask | null> {
  const text = { ...had, ...patch };
  const moved = text.at !== had.at || text.days.join() !== had.days.join() || (text.enabled && !had.enabled);
  const { title, ask, days, at, repo, proposes, tell, mail, enabled } = text;
  const row = await db
    .updateTable('brief_tasks')
    .set({ title, ask, days, at, repo, proposes, tell, mail, enabled, ...(moved ? { last_day: lastDue(text, now, timezone) } : {}) })
    .where('id', '=', had.id)
    .returningAll()
    .executeTakeFirst();

  return row ? toTask(row) : null;
}

export async function dropTask(db: Db, id: string): Promise<void> {
  await db.deleteFrom('brief_tasks').where('id', '=', id).execute();
}

// The day it was due, for whoever takes it first.
export async function takeTaskDay(db: Db, task: BriefTask, day: string): Promise<boolean> {
  const row = await db
    .updateTable('brief_tasks')
    .set({ last_day: day })
    .where('id', '=', task.id)
    .where('enabled', '=', true)
    .where((eb) => eb.or([eb('last_day', 'is', null), eb('last_day', '<', day)]))
    .returning('id')
    .executeTakeFirst();

  return row !== undefined;
}

// A time it runs, in its line; null when one hasn't ended yet.
export async function addRun(db: Db, taskId: string): Promise<TaskRun | null> {
  const row = await db
    .insertInto('brief_task_runs')
    .values({ task_id: taskId })
    .onConflict((oc) =>
      oc
        .column('task_id')
        .where(sql<boolean>`status in ('queued', 'running')`)
        .doNothing(),
    )
    .returningAll()
    .executeTakeFirst();

  return row ? toRun(row) : null;
}

export async function startRun(db: Db, id: string): Promise<boolean> {
  const row = await db
    .updateTable('brief_task_runs')
    .set({ status: 'running', started_at: sql<string>`now()` })
    .where('id', '=', id)
    .where('status', '=', 'queued')
    .returning('id')
    .executeTakeFirst();

  return row !== undefined;
}

// How it ended, for whoever says it first.
export async function endRun(db: Db, id: string, end: { status: RunStatus; summary?: string; messageN?: number }): Promise<boolean> {
  const row = await db
    .updateTable('brief_task_runs')
    .set({ status: end.status, summary: end.summary ?? null, message_n: end.messageN ?? null, ended_at: sql<string>`now()` })
    .where('id', '=', id)
    .where('status', 'in', OPEN)
    .returning('id')
    .executeTakeFirst();

  return row !== undefined;
}

// Those that haven't ended, the oldest first, each with its task.
export async function openRuns(db: Db): Promise<Array<{ run: TaskRun; task: BriefTask }>> {
  const runs = await db.selectFrom('brief_task_runs').selectAll().where('status', 'in', OPEN).orderBy('created_at').orderBy('id').execute();
  if (!runs.length) return [];
  const rows = await db
    .selectFrom('brief_tasks')
    .selectAll()
    .where(
      'id',
      'in',
      runs.map((run) => run.task_id),
    )
    .execute();
  const tasks = new Map(rows.map((row) => [row.id, toTask(row)]));

  return runs.flatMap((run) => {
    const task = tasks.get(run.task_id);

    return task ? [{ run: toRun(run), task }] : [];
  });
}

export async function runsOf(db: Db, taskId: string, limit = 20): Promise<TaskRun[]> {
  const rows = await db.selectFrom('brief_task_runs').selectAll().where('task_id', '=', taskId).orderBy('created_at', 'desc').limit(limit).execute();

  return rows.map(toRun);
}

// The last of each one.
export async function lastRuns(db: Db, tasks: readonly string[]): Promise<Map<string, TaskRun>> {
  if (!tasks.length) return new Map();
  const rows = await db
    .selectFrom('brief_task_runs')
    .distinctOn('task_id')
    .selectAll()
    .where('task_id', 'in', [...tasks])
    .orderBy('task_id')
    .orderBy('created_at', 'desc')
    .execute();

  return new Map(rows.map((row) => [row.task_id, toRun(row)]));
}
