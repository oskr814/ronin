import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { wallClock } from '@platform/config/timezone.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { briefOf } from '@domains/chat/brief/store.js';
import { addRun, enabledTasks, openRuns, startRun, takeTaskDay, taskDue, type BriefTask, type TaskRun } from '@domains/chat/brief/tasks.js';
import { hasQueued } from '@domains/chat/store.js';
import { personOf } from '@apps/api/dashboard/chat/actions/check.js';
import { briefPending, queueBrief } from '../queue.js';
import { briefConversation } from '../send.js';
import { reposOf } from './repos.js';
import { failRun, refOf, settleRun } from './settle.js';

// The tasks at their hour (#961): what's due gets in line, and each person's
// goes one at a time, after their brief and whatever they're being answered.

// tone: keep, what the page says of a run.
const NO_ACCESS = 'No se pudo hacer: ya no hay acceso para actuar en un repositorio del workspace.';

// Its job, when nothing of theirs is under way; or why it can't be.
async function start(db: Db, run: TaskRun, task: BriefTask, now: Date): Promise<boolean> {
  const { workspaceId, login } = task;
  const repos = await reposOf(db, task);
  const { access } = await personOf(login);
  const conversation = repos.length ? await briefConversation(db, await briefOf(db, workspaceId, login), access) : null;
  if (!conversation) {
    await failRun(db, run, task, task.repo ? `No se pudo hacer: ya no hay acceso para actuar en ${task.repo}.` : NO_ACCESS);

    return false;
  }

  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext(${`ronin:briefs:${workspaceId}:${login}`}))`.execute(trx);
    if ((await briefPending(trx, workspaceId, login)) || (await hasQueued(trx, conversation.id, login))) return false;
    if (!(await startRun(trx, run.id))) return false;
    const { day } = wallClock(now, config.timezone);
    await queueBrief(trx, {
      ref: refOf(run),
      workspaceId,
      login,
      conversation: conversation.id,
      day,
      attempt: 1,
      since: null,
      task: { id: task.id, run: run.id },
    });

    return true;
  });
}

// The ones in line, as far as they can go now.
export async function startRuns(db: Db, now = new Date()): Promise<string[]> {
  const started: string[] = [];
  for (const { run, task } of await openRuns(db)) {
    if (run.status !== 'queued') continue;
    try {
      if (await start(db, run, task, now)) started.push(task.title);
    } catch (error) {
      // The others still go.
      log.error(`planificador: no se pudo empezar una tarea programada de ${task.login}`, error);
    }
  }

  return started;
}

export async function followTasks(db: Db, now = new Date()): Promise<string[]> {
  for (const task of await enabledTasks(db)) {
    const day = taskDue(task, now, config.timezone);
    if (day && (await takeTaskDay(db, task, day))) await addRun(db, task.id);
  }
  for (const { run, task } of await openRuns(db))
    if (run.status === 'running')
      await settleRun(db, run, task, now).catch((error) => log.error(`planificador: no se pudo cerrar una tarea programada de ${task.login}`, error));
  const started = await startRuns(db, now);
  if (started.length) log.info(`planificador: ${started.length} tarea(s) programada(s) en cola`);

  return started;
}
