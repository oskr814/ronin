import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { sameProcess } from '@platform/workers/process.js';
import { startAnew } from '@domains/chat/brief/context.js';
import { rulesOf } from '@domains/chat/brief/following.js';
import { briefText, urgentText } from '@domains/chat/brief/prompt.js';
import { listProposals } from '@domains/chat/brief/proposals.js';
import { BRIEF_EVENT, getBrief, URGENT_EVENT } from '@domains/chat/brief/store.js';
import { wake } from '@domains/chat/lifecycle.js';
import { failWorking, getConversation, getSession, requeue, updateMessage } from '@domains/chat/store.js';
import type { ChatStatus, Conversation } from '@domains/chat/types.js';
import { personOf } from '@apps/api/dashboard/chat/actions/check.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { ATTEMPTS, waitAfter, type BriefJob } from './queue.js';
import { addTurn, previousOf, unlooked } from './send.js';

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

interface Turn {
  n: number;
  status: ChatStatus;
}

interface State {
  asked: Turn;
  answer: Turn | null;
  stopped: boolean;
}

const UNANSWERED: ChatStatus[] = ['queued', 'taken', 'told'];

async function turnOf(db: Db, job: BriefJob): Promise<number | null> {
  const row = await db
    .selectFrom('conversation_messages')
    .select('n')
    .where('conversation_id', '=', job.conversation)
    .where('kind', '=', 'person')
    .where(sql<string>`event->'data'->>'ref'`, '=', job.ref)
    .executeTakeFirst();

  return row?.n ?? null;
}

// How the turn `n` is, its last answer, and whether the person stopped it.
// What was written after it may have been answered with it.
async function stateOf(db: Db, job: BriefJob, n: number): Promise<State> {
  const rows = await db
    .selectFrom('conversation_messages')
    .select(['n', 'kind', 'status', 'reply_to', 'event'])
    .where('conversation_id', '=', job.conversation)
    .where('session_login', '=', job.login)
    .where('n', '>=', n)
    .orderBy('n')
    .execute();
  const replies = rows.filter((m) => m.kind === 'ronin' && m.reply_to !== null && m.reply_to >= n);
  const first = Math.min(...replies.map((m) => m.reply_to!));
  const answer = replies.filter((m) => m.reply_to === first).at(-1);
  const asked = rows.find((m) => m.n === n)!;

  return {
    asked: { n, status: asked.status as ChatStatus },
    answer: answer ? { n: answer.n, status: answer.status as ChatStatus } : null,
    stopped: rows.some((m) => (m.event as { code?: string } | null)?.code === 'stopped'),
  };
}

// The turn in the conversation: the one an earlier attempt wrote, in the queue again if it ended badly, or a new one.
export async function askFor(db: Db, job: BriefJob, conversation: Conversation): Promise<number> {
  const had = await turnOf(db, job);
  if (had !== null) {
    const { asked, answer, stopped } = await stateOf(db, job, had);
    if (!stopped && asked.status === 'done' && answer?.status !== 'done') await requeue(db, conversation.id, [had]);

    return had;
  }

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
    const { asked, answer, stopped } = await stateOf(db, job, n);
    if (answer?.status === 'done') return 'answered';
    if (stopped) return 'stopped';

    const open = UNANSWERED.includes(asked.status) || answer?.status === 'working';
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
  const { answer } = await stateOf(db, job, n);
  if (answer?.status !== 'failed') return;

  await updateMessage(db, conversation, answer.n, {
    text: `La respuesta se cortó. Se vuelve a intentar en ${waitAfter(job.attempt) / 60_000} minutos.`,
    status: 'notice',
  });
}

export async function runBrief(db: Db, job: BriefJob, pollMs = POLL_MS): Promise<void> {
  const brief = await getBrief(db, job.workspaceId, job.login);
  const conversation = await getConversation(db, job.conversation);
  // Turned off since it was queued.
  if (!brief?.enabled || (job.signals && !brief.urgent) || !conversation) return;

  const n = await askFor(db, job, conversation);
  const { asked } = await stateOf(db, job, n);
  if (UNANSWERED.includes(asked.status)) await wake(db, conversation, job.login, null);
  if ((await waitAnswer(db, job, n, pollMs)) !== 'failed') return;

  if (job.attempt < ATTEMPTS) await sayAgain(db, job, conversation, n);
  throw new Error(`el agente no respondió (intento ${job.attempt} de ${ATTEMPTS})`);
}
