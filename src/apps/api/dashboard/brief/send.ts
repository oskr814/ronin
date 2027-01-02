import type { Db } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { can } from '@domains/access/team.js';
import type { Access } from '@domains/access/types.js';
import { startAnew } from '@domains/chat/brief/context.js';
import { MAIN, rulesOf, sourcesOff, WORK } from '@domains/chat/brief/following.js';
import { briefText } from '@domains/chat/brief/prompt.js';
import { listProposals, PROPOSE_ISSUES } from '@domains/chat/brief/proposals.js';
import { BRIEF_EVENT, briefDue, enabledBriefs, isBrief, isUrgent, keepConversation, takeDay, type Brief } from '@domains/chat/brief/store.js';
import { wake } from '@domains/chat/lifecycle.js';
import { addMessage, getConversation, hasQueued, listMessages, startConversation } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import { personOf } from '@apps/api/dashboard/chat/actions/check.js';
import { READ_ACTIONS } from '@apps/api/dashboard/chat/actions/reads.js';
import { workspaceItem, workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { toolsOf } from '@platform/tools/store.js';

// The morning's brief (#961), asked for at each person's hour: a turn of
// their own chat, with what they see now, that only reads and proposes
// issues. What they write there after goes as in any other conversation.

const TITLE = 'Resumen';

// Where the person gets theirs: it reads one of the repositories they act on.
export async function briefConversation(db: Db, brief: Brief, access: Access): Promise<Conversation | null> {
  const may = (await workspaceRepos(db, brief.workspaceId, access)).map((e) => e.productRepo).filter((repo) => can(access, repo, 'acciones'));
  if (!may.length) return null;
  const had = brief.conversationId ? await getConversation(db, brief.conversationId) : null;
  if (had?.repo && may.includes(had.repo)) return had;

  const made = await startConversation(db, { workspaceId: brief.workspaceId, owner: brief.login, repo: may[0]!, text: TITLE });
  await keepConversation(db, brief, made.id);

  return made;
}

// What ronin said in the last one, if it's still near, and of what was urgent since.
async function previousOf(db: Db, conversation: Conversation, login: string): Promise<string | null> {
  const asked = (await listMessages(db, conversation.id, login)).messages;
  const last = asked.filter((m) => isBrief(m) && !isUrgent(m)).at(-1);
  if (!last) return null;
  const since = asked.filter((m) => m.n >= last.n);
  const ours = new Set(since.filter(isBrief).map((m) => m.n));

  return (
    since
      .filter((m) => m.kind === 'ronin' && m.status === 'done' && m.replyTo !== null && ours.has(m.replyTo))
      .map((m) => m.text)
      .join('\n\n') || null
  );
}

// A turn nobody wrote, in the person's name: it reads with what they see, and only proposes.
export async function askBrief(db: Db, brief: Brief, conversation: Conversation, event: { code: string; data: { day: string } }, text: string): Promise<void> {
  const item = workspaceItem(brief.workspaceId);
  await addMessage(db, conversation, {
    kind: 'person',
    author: brief.login,
    text,
    status: 'queued',
    mode: 'ask',
    event,
    offered: [...READ_ACTIONS, PROPOSE_ISSUES].map((action) => ({ action, item })),
  });
  await wake(db, conversation, brief.login, null);
}

// What the workspace left out of it, as the agent knows it.
async function unlooked(db: Db, workspaceId: string, repos: string[]): Promise<string[]> {
  const off = await sourcesOff(db, workspaceId);
  if (!off.size) return [];
  const tools = new Map((await toolsOf(repos, db)).map((tool) => [tool.id, tool.slug]));

  // tone: keep, the agent reads it.
  return [...off].flatMap((id) =>
    id === WORK ? 'el trabajo detenido' : id === MAIN ? 'la rama principal' : tools.has(id) ? `la herramienta ${tools.get(id)}` : [],
  );
}

async function sendBrief(db: Db, brief: Brief, day: string): Promise<boolean> {
  const { access } = await personOf(brief.login);
  const conversation = await briefConversation(db, brief, access);
  // Without access now, or with something still waiting for an answer (no quota), today's doesn't go.
  const goes = conversation !== null && !(await hasQueued(db, conversation.id, brief.login));
  if (!(await takeDay(db, brief, day, goes)) || !goes) return false;

  const repos = (await workspaceRepos(db, brief.workspaceId, access)).map((e) => e.productRepo);
  const proposals = await listProposals(db, brief.workspaceId, repos, { decided: true });
  const previous = await previousOf(db, conversation, brief.login);
  const rules = await rulesOf(db, brief.workspaceId, brief.login);
  const skip = await unlooked(db, brief.workspaceId, repos);
  await startAnew(db, conversation, brief.login);
  await askBrief(db, brief, conversation, { code: BRIEF_EVENT, data: { day } }, briefText({ repos, since: brief.lastAt, previous, proposals, rules, skip }));

  return true;
}

export async function scheduleBriefs(db: Db, now = new Date()): Promise<string[]> {
  const sent: string[] = [];
  for (const brief of await enabledBriefs(db)) {
    const day = briefDue(brief, now, config.timezone);
    if (!day) continue;
    try {
      if (await sendBrief(db, brief, day)) sent.push(brief.login);
    } catch (error) {
      // The others still get theirs.
      log.error(`planificador: no se pudo pedir el resumen de ${brief.login}`, error);
    }
  }
  if (sent.length) log.info(`planificador: resumen pedido para ${sent.join(', ')}`);

  return sent;
}
