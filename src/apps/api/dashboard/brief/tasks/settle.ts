import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { sendMail } from '@platform/notify/notifier.js';
import { endRun, type BriefTask, type TaskRun } from '@domains/chat/brief/tasks.js';
import { getBrief } from '@domains/chat/brief/store.js';
import { getConversation, getMessage, markRead } from '@domains/chat/store.js';
import type { ChatMessage, Conversation } from '@domains/chat/types.js';
import { FROM_NAME, mailOf, plain } from '../mail.js';
import { lastJob, retriable } from '../queue.js';
import { stateOf, turnOf } from '../turn.js';
import { unreadBefore } from './unread.js';

// How a task's run ended (#961), out of its turn in the conversation: said
// once, and told to the person as they want it told.

export const refOf = (run: Pick<TaskRun, 'id'>) => `task:${run.id}`;

// As the prompt has it written (domains/chat/brief/prompt.ts).
const NONE = /^\W*sin novedades\b[:.]?\s*/i;
const MOST = 160;

const firstLine = (text: string) =>
  plain(text, '')
    .split('\n')
    .map((line) => line.replace(/^[#>\s]+/, '').trim())
    .find(Boolean) ?? '';

const short = (line: string) => (line.length > MOST ? `${line.slice(0, MOST - 1).trimEnd()}…` : line);

export function outcomeOf(text: string): { status: 'found' | 'none'; summary: string } {
  const line = firstLine(text);
  if (!NONE.test(line)) return { status: 'found', summary: short(line.replace(/[.:]$/, '')) };
  const looked = line.replace(NONE, '');

  return { status: 'none', summary: short(looked ? `${looked[0]!.toUpperCase()}${looked.slice(1)}` : 'Sin novedades') };
}

async function mail(task: BriefTask, text: string): Promise<void> {
  const to = task.mail ? await mailOf(task.login) : null;
  if (!to) return;
  const base = config.dashboard.url;
  const said = plain(text, base).trim();

  await sendMail(
    {
      to,
      subject: `${task.title}: ${short(firstLine(text)).replace(/[.:]$/, '')}`,
      text: [said, ...(base ? [`Para responder: ${base}/`, `Para cambiar esta tarea: ${base}/seguimiento/${task.id}`] : [])].join('\n\n'),
      team: true,
    },
    FROM_NAME,
  );
}

// Nothing to tell: it's in the conversation, and read, unless something before it isn't.
async function keepQuiet(db: Db, conversation: Conversation, login: string, turn: number, answer: number): Promise<void> {
  if (!(await unreadBefore(db, conversation.id, login, turn))) await markRead(db, conversation, login, answer);
}

export async function failRun(db: Db, run: TaskRun, task: BriefTask, why: string): Promise<void> {
  if (!(await endRun(db, run.id, { status: 'failed', summary: why })) || task.tell === 'never') return;
  await mail(task, why).catch((error) => log.error(`tareas programadas: no se pudo enviar el correo de ${task.login}`, error));
}

async function answered(db: Db, run: TaskRun, task: BriefTask, conversation: Conversation, turn: number, answer: ChatMessage): Promise<void> {
  const { status, summary } = outcomeOf(answer.text);
  if (!(await endRun(db, run.id, { status, summary, messageN: answer.n }))) return;

  const quiet = task.tell === 'never' || (task.tell === 'found' && status === 'none');
  if (quiet) return keepQuiet(db, conversation, task.login, turn, answer.n);
  await mail(task, answer.text).catch((error) => log.error(`tareas programadas: no se pudo enviar el correo de ${task.login}`, error));
}

// One under way, if it ended. While its job goes on or will go again, it hasn't.
export async function settleRun(db: Db, run: TaskRun, task: BriefTask, now = new Date()): Promise<void> {
  const ref = refOf(run);
  const job = await lastJob(db, ref);
  if (job && (job.status === 'queued' || retriable(job, now))) return;

  const where = (await getBrief(db, task.workspaceId, task.login))?.conversationId;
  const conversation = where ? await getConversation(db, job?.conversation ?? where) : null;
  const turn = conversation ? await turnOf(db, conversation.id, ref) : null;
  const state = conversation && turn !== null ? await stateOf(db, conversation.id, task.login, turn) : null;
  if (conversation && turn !== null && state?.answer?.status === 'done') {
    const answer = await getMessage(db, conversation.id, task.login, state.answer.n);
    if (answer) return answered(db, run, task, conversation, turn, answer);
  }
  // Its own process is still on it.
  if (job?.status === 'running') return;
  if (state?.stopped || (state && !state.open && state.answer?.status !== 'failed' && job?.status === 'done')) {
    await endRun(db, run.id, { status: 'stopped', summary: 'Se detuvo antes de terminar' });

    return;
  }
  // No quota: the conversation keeps it.
  if (state?.open && job?.status === 'done') return;

  await failRun(db, run, task, 'No se pudo hacer: el agente no respondió.');
}
