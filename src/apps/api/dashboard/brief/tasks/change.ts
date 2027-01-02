import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { addRun, addTask, editTask, getTask, MAX_TASKS, tasksOf, type BriefTask, type TaskText } from '@domains/chat/brief/tasks.js';
import { mailOf, NO_MAIL } from '../mail.js';
import { startRuns } from './follow.js';

// A person's tasks, changed from Seguimiento or the chat (#961): the same checks for both.

export type Changed = { task: BriefTask } | { error: string; status: 404 | 409 };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const GONE: Changed = { error: 'Esa tarea ya no existe.', status: 404 };

// Only their own.
export async function theirs(db: Db, workspaceId: string, login: string, id: string): Promise<BriefTask | null> {
  const task = UUID.test(id) ? await getTask(db, id) : null;

  return task?.workspaceId === workspaceId && task.login === login ? task : null;
}

async function refused(patch: Partial<TaskText>, login: string, repos: string[]): Promise<Changed | null> {
  if (patch.repo && !repos.includes(patch.repo)) return { error: `No hay permiso para actuar en ${patch.repo}.`, status: 409 };
  if (patch.mail && !(await mailOf(login))) return { error: NO_MAIL, status: 409 };

  return null;
}

const once = (days: number[]) => [...new Set(days)].sort((a, b) => a - b);

export async function makeTask(db: Db, workspaceId: string, login: string, repos: string[], text: TaskText, now = new Date()): Promise<Changed> {
  const no = await refused(text, login, repos);
  if (no) return no;
  if ((await tasksOf(db, workspaceId, login)).length >= MAX_TASKS)
    return { error: `Son ${MAX_TASKS} tareas como máximo: se puede eliminar alguna.`, status: 409 };

  return { task: await addTask(db, workspaceId, login, { ...text, days: once(text.days) }, now, config.timezone) };
}

export async function changeTask(db: Db, had: BriefTask, repos: string[], patch: Partial<TaskText>, now = new Date()): Promise<Changed> {
  // What it already had isn't looked at again: an access lost later is said when it runs.
  const no = await refused({ ...patch, ...(patch.repo === had.repo ? { repo: null } : {}), ...(had.mail ? { mail: false } : {}) }, had.login, repos);
  if (no) return no;
  const task = await editTask(db, had, { ...patch, ...(patch.days ? { days: once(patch.days) } : {}) }, now, config.timezone);

  return task ? { task } : GONE;
}

// At once, or in its line; false when it's already there.
export async function runNow(db: Db, task: BriefTask): Promise<boolean> {
  if (!(await addRun(db, task.id))) return false;
  await startRuns(db);

  return true;
}
