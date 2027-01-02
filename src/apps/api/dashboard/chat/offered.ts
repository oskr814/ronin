import { CHAT_ACTION_IDS, isRequestItem, PREVIEW_EXEC, PREVIEW_LOGS, PREVIEW_RESTART } from '@platform/actions/catalog/chat.js';
import { isBriefConversation } from '@domains/chat/brief/store.js';
import { PROPOSE_ISSUES } from '@domains/chat/brief/proposals.js';
import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import { READ_ACTIONS } from './actions/reads.js';
import { PLAN_ACTIONS, planOfItem } from './actions/plan-change.js';
import { workspaceOffered } from './workspace.js';
import type { ChatOffer, Conversation } from '@domains/chat/types.js';
import { actionsOf, itemContext } from '@apps/api/dashboard/items/service.js';
import { requestsOffered } from './requests.js';
import type { Viewer } from './viewed.js';

// What the page offers who writes in the chat (#1081, 3.3), read when they
// send it and kept with their message: the session's process can't read the
// page's list, and lets its agent ask only for these. Each with the item it
// acts on: a PR's actions on the PR, also in a conversation opened from its
// issue (doubt 2); the rest on the issue.

type Ctx = NonNullable<Awaited<ReturnType<typeof itemContext>>>;

const isPr = (ctx: Ctx) => ctx.ref.kind === 'pr';

const idOf = (ctx: Ctx) => (ctx.ref.kind === 'work' ? ctx.ref.id : `${ctx.entry.productRepo}#${ctx.ref.number}`);

const NEW_ISSUE = 'new-issue';
const ASK_REVIEW = 'ask-review';
const ANALYZE = 'analyze';
const MARK = 'mark';
const PUBLISH = 'publish-findings';
const UNDO = 'undo-change';
const PREVIEW_VARS = 'preview-vars';
const TOOL_CONNECT = 'tool-connect';

// The conversation's items, and the PR an issue's page shows.
async function itemsOf(who: Viewer, items: string[]): Promise<Ctx[]> {
  const read = async (id: string) => ({ id, ctx: await itemContext(who.access, id) });
  const found = await Promise.all(items.map(read));
  const prs = found.flatMap(({ ctx }) => (ctx && ctx.ref.kind !== 'pr' && ctx.ref.pr !== undefined ? [`${ctx.entry.productRepo}#${ctx.ref.pr}`] : []));
  const more = await Promise.all(prs.filter((id) => !items.includes(id)).map(read));

  return [...found, ...more].flatMap(({ ctx }) => (ctx ? [ctx] : []));
}

// What the pages of an issue and its PR offer: also to a spec's session (#1086).
export async function itemOffered(who: Viewer, items: string[]): Promise<ChatOffer[]> {
  const all = [...new Set(items)];
  const ctxs = (
    await itemsOf(
      who,
      all.filter((i) => !isRequestItem(i)),
    )
  ).sort((a, b) => Number(isPr(b)) - Number(isPr(a)));
  const offered = new Map<string, string>();
  for (const ctx of ctxs) {
    const item = idOf(ctx);
    for (const action of await actionsOf(ctx, { login: who.login, access: who.access }))
      if (CHAT_ACTION_IDS.has(action.id) && !offered.has(action.id)) offered.set(action.id, item);
  }
  // Reading another item or repository (#959): what the person sees, checked when the API reads it.
  if (ctxs[0]) for (const name of READ_ACTIONS) offered.set(name, idOf(ctxs[0]));
  // A new issue (#1086), as the «+» of the repo offers it on every page: it says it comes from here.
  if (ctxs[0] && can(who.access, ctxs[0].entry.productRepo, 'acciones')) offered.set(NEW_ISSUE, idOf(ctxs[0]));
  // A tool of its workspace (#1670): asked by who may act there, confirmed by an administrator.
  if (ctxs[0] && can(who.access, ctxs[0].entry.productRepo, 'acciones')) offered.set(TOOL_CONNECT, idOf(ctxs[0]));
  // The parts of its plan (#1241): no button of the page.
  if (ctxs[0] && can(who.access, ctxs[0].entry.productRepo, 'acciones') && (await planOfItem(ctxs[0].entry.productRepo, idOf(ctxs[0]))))
    for (const action of PLAN_ACTIONS) offered.set(action, idOf(ctxs[0]));
  // Findings on an open PR's code (#1149, part 3): no button of the page, only the chat asks for them.
  const open = ctxs.find((ctx) => ctx.detail.pr?.state === 'OPEN');
  if (open && can(who.access, open.entry.productRepo, 'acciones')) {
    offered.set(ASK_REVIEW, idOf(open));
    offered.set(ANALYZE, idOf(open));
    // What holds up an answer, marked on its code (part 5).
    offered.set(MARK, idOf(open));
    // The findings kept here, as comments on its lines.
    offered.set(PUBLISH, idOf(open));
    // Its last change not sent yet, undone (#1146): whether there's one is read when it's asked for.
    offered.set(UNDO, idOf(open));
    // The variables its preview lacks (#1162).
    offered.set(PREVIEW_VARS, idOf(open));
  }
  // The data of the preview the page shows, and its restart, while it's up, to who may act
  // there: the session runs it (domains/chat/actions/preview.ts).
  for (const { entry, detail } of ctxs)
    if (detail.preview && !detail.preview.paused && !offered.has(PREVIEW_EXEC) && can(who.access, entry.productRepo, 'acciones'))
      for (const name of [PREVIEW_EXEC, PREVIEW_LOGS, PREVIEW_RESTART]) offered.set(name, `${entry.productRepo}#${detail.preview.prNumber}`);

  // A person's request (#1467): decided there, never by its issue's own Delegar or spec, which wouldn't tell the request.
  const requests = await requestsOffered(who, all);
  if (requests.some((o) => o.action === 'request-decide')) for (const action of ['assign', 'spec']) offered.delete(action);
  // Before it has an issue there's no other item to read from.
  const request = all.find(isRequestItem);
  if (!ctxs.length && request) for (const name of READ_ACTIONS) offered.set(name, request);

  return [...[...offered].map(([action, item]) => ({ action, item })), ...requests];
}

export async function offeredFor(who: Viewer, conversation: Conversation, items: string[] = conversation.items): Promise<ChatOffer[] | null> {
  // The workspace's: what Hoy offers (#1083).
  if (conversation.kind === 'workspace' && conversation.workspaceId !== null) {
    try {
      const offered = await workspaceOffered(getDb(), conversation.workspaceId, who.access);
      const item = offered[0]?.item;

      // And reading an item or a repository (#959), when it offers anything: the person sees one of its repositories.
      if (!item) return offered;
      // Where their brief is (#961), its proposed issues are also adjusted.
      const proposes = offered.some((o) => o.action === NEW_ISSUE) && (await isBriefConversation(getDb(), conversation.id));

      return [...offered, ...[...READ_ACTIONS, ...(proposes ? [PROPOSE_ISSUES] : [])].map((action) => ({ action, item }))];
    } catch (error) {
      log.error(`chat: no se pudo leer qué ofrece el workspace en ${conversation.id}`, error);

      return null;
    }
  }
  if (conversation.kind !== 'item' || !items.length) return null;

  try {
    return await itemOffered(who, items);
  } catch (error) {
    // Unread, the session asks for nothing this turn: the message goes anyway.
    log.error(`chat: no se pudo leer qué ofrece la página en ${conversation.id}`, error);

    return null;
  }
}
