import type { Db } from '@platform/db/db.js';
import { startAnew } from '@domains/chat/brief/context.js';
import { taskText } from '@domains/chat/brief/prompt.js';
import { listProposals } from '@domains/chat/brief/proposals.js';
import { TASK_EVENT } from '@domains/chat/brief/store.js';
import { getTask, runsOf, type BriefTask, type TaskRun } from '@domains/chat/brief/tasks.js';
import { getMessage } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import type { BriefJob } from '../queue.js';
import { addTurn } from '../send.js';
import { reposOf } from './repos.js';

// A task's turn (#961): as it's written now, which may not be how it was when it got in line.

export async function taskOf(db: Db, { id, run }: NonNullable<BriefJob['task']>): Promise<{ task: BriefTask; run: TaskRun } | null> {
  const task = await getTask(db, id);
  const open = task && (await runsOf(db, id)).find((one) => one.id === run);

  return task && open ? { task, run: open } : null;
}

// What it said the last time it got to the end.
async function previousOf(db: Db, conversation: Conversation, task: BriefTask): Promise<{ at: string; said: string } | null> {
  const last = (await runsOf(db, task.id)).find((run) => run.messageN !== null);
  const said = last && (await getMessage(db, conversation.id, task.login, last.messageN!));

  return said ? { at: last.createdAt, said: said.text } : null;
}

export async function askTask(db: Db, job: BriefJob, conversation: Conversation): Promise<number> {
  const found = await taskOf(db, job.task!);
  if (!found) throw new Error('la tarea ya no existe');
  const { task } = found;
  const repos = await reposOf(db, task);
  if (!repos.length) throw new Error('la persona ya no tiene acceso a sus repositorios');
  const proposals = task.proposes ? await listProposals(db, task.workspaceId, repos, { decided: true }) : [];
  const previous = await previousOf(db, conversation, task);
  await startAnew(db, conversation, task.login);

  const event = { code: TASK_EVENT, data: { day: job.day, ref: job.ref, task: { id: task.id, title: task.title } } };
  return addTurn(db, job, conversation, event, taskText({ task, repos, previous, proposals }), task.proposes);
}
