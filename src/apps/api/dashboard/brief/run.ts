import type { Db } from '@platform/db/db.js';
import { sameProcess } from '@platform/workers/process.js';
import { startAnew } from '@domains/chat/brief/context.js';
import { rulesOf } from '@domains/chat/brief/following.js';
import { briefText, urgentText } from '@domains/chat/brief/prompt.js';
import { listProposals } from '@domains/chat/brief/proposals.js';
import { BRIEF_EVENT, getBrief, URGENT_EVENT } from '@domains/chat/brief/store.js';
import { wake } from '@domains/chat/lifecycle.js';
import { failWorking, getConversation, getSession, requeue, updateMessage } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import { personOf } from '@apps/api/dashboard/chat/actions/check.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { ATTEMPTS, waitAfter, type BriefJob } from './queue.js';
import { addTurn, previousOf, unlooked } from './send.js';
import { askTask, taskOf } from './tasks/ask.js';
import { settleRun } from './tasks/settle.js';
import { stateOf, turnOf, waits } from './turn.js';

// A brief's job (#961): it writes the turn, and waits for its answer. An
// attempt after another goes on with the same turn, wherever it was left.

// Polls, not time: a computer that slept in between hasn't waited.
const POLL_MS = 2_000;
// With no process for it, how long until it isn't coming: one takes a moment to start.
const GONE_POLLS = 30;
// What's alive and still hasn't answered doesn't hold its place any longer.
const MOST_POLLS = 1_350;

// 'waiting': nobody answers it now (no quota, a turn that's long), and the chat's own queue keeps it.
export type Ended = 'answered' | 'stopped' | 'waiting' | 'failed';

// The turn in the conversation: the one an earlier attempt wrote, in the queue again if it ended badly, or a new one.
export async function askFor(db: Db, job: BriefJob, conversation: Conversation): Promise<number> {
  const had = await turnOf(db, conversation.id, job.ref);
  if (had !== null) {
    const { asked, answer, stopped } = await stateOf(db, conversation.id, job.login, had);
    if (!stopped && asked.status === 'done' && answer?.status !== 'done') await requeue(db, conversation.id, [had]);

    return had;
  }

  if (job.task) return askTask(db, job, conversation);
  const rules = await rulesOf(db, job.workspaceId, job.login);
  const data = { day: job.day, ref: job.ref };
  if (job.signals) return addTurn(db, job, conversation, { code: URGENT_EVENT, data }, urgentText({ signals: job.signals, rules }));

  const { access } = await personOf(job.login);
  const repos = (await workspaceRepos(db, job.workspaceId, access)).map((e) => e.productRepo);
  const proposals = await listProposals(db, job.workspaceId, repos, { decided: true });
  const previous = await previousOf(db, conversation, job.login);
  const skip = await unlooked(db, job.workspaceId, repos);
  await startAnew(db, conversation, job.login);

  return addTurn(db, job, conversation, { code: BRIEF_EVENT, data }, briefText({ repos, since: job.since, previous, proposals, rules, skip }));
}

async function alive(db: Db, job: BriefJob): Promise<boolean> {
  const session = await getSession(db, job.conversation, job.login);

  return session !== null && session.status !== 'idle' && sameProcess(session.pid, session.pidMark);
}

export async function waitAnswer(db: Db, job: BriefJob, n: number, pollMs = POLL_MS): Promise<Ended> {
  let gone = 0;
  for (let polls = 0; polls < MOST_POLLS; polls++) {
    const { asked, answer, open, stopped } = await stateOf(db, job.conversation, job.login, n);
    if (answer?.status === 'done') return 'answered';
    if (stopped) return 'stopped';

    if (!open) return answer?.status === 'failed' ? 'failed' : 'stopped';

    gone = (await alive(db, job)) ? 0 : gone + 1;
    if (gone >= GONE_POLLS) {
      if (asked.status === 'queued') return 'waiting';
      // Its process went halfway.
      await failWorking(db, job.conversation, job.login);

      return 'failed';
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  return 'waiting';
}

// Of an answer that goes again: not that it has to be asked for by hand.
async function sayAgain(db: Db, job: BriefJob, conversation: Conversation, n: number): Promise<void> {
  const { answer } = await stateOf(db, job.conversation, job.login, n);
  if (answer?.status !== 'failed') return;

  await updateMessage(db, conversation, answer.n, {
    text: `La respuesta se cortó. Se vuelve a intentar en ${waitAfter(job.attempt) / 60_000} minutos.`,
    status: 'notice',
  });
}

async function wanted(db: Db, job: BriefJob): Promise<boolean> {
  if (job.task) return (await taskOf(db, job.task)) !== null;
  const brief = await getBrief(db, job.workspaceId, job.login);

  return Boolean(brief?.enabled && (!job.signals || brief.urgent));
}

export async function runBrief(db: Db, job: BriefJob, pollMs = POLL_MS): Promise<void> {
  const conversation = await getConversation(db, job.conversation);
  // Turned off, or the task taken out, since it was queued.
  if (!conversation || !(await wanted(db, job))) return;

  const n = await askFor(db, job, conversation);
  const { asked } = await stateOf(db, job.conversation, job.login, n);
  if (waits(asked)) await wake(db, conversation, job.login, null);
  if ((await waitAnswer(db, job, n, pollMs)) !== 'failed') {
    const task = job.task && (await taskOf(db, job.task));
    if (task) await settleRun(db, task.run, task.task);

    return;
  }

  if (job.attempt < ATTEMPTS) await sayAgain(db, job, conversation, n);
  throw new Error(`el agente no respondió (intento ${job.attempt} de ${ATTEMPTS})`);
}
