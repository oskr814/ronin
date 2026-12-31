import { CHAT_ACTION_OF, chatActionsFor, chatCardOf, isItemAct, ITEM_ACT } from '@platform/actions/catalog/chat.js';
import { DASHBOARD_API } from '@platform/actions/catalog/chat/dashboard-api.js';
import { isWriteAction } from '@platform/actions/catalog/chat/dashboard-writes.js';
import type { ActionView } from '@apps/api/dashboard/items/types.js';
import { can } from '@domains/access/team.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { filesContext, itemContext, offeredTo } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { GONE, NO_PERMISSION } from './check.js';
import type { Read } from './reads.js';

// How the chat asks for one of the page's: by a name of its own, by item.act
// with its id, or by the API's path (dashboard-writes.ts).
function askedWith(listed: ActionView) {
  const { id, label, help } = listed;
  const own = chatActionsFor([id]).filter((name) => CHAT_ACTION_OF[name]?.action === id);
  const ways = [
    ...own.map((name) => ({ name })),
    ...(isItemAct(id) ? [{ name: ITEM_ACT, action: id }] : []),
    ...(isWriteAction(id) ? [{ name: DASHBOARD_API, action: id }] : []),
  ];
  const names = listed.apps ?? listed.choices?.map((choice) => choice.name);
  // What Vincular offers to pick (#1146, 1): the repo's open pull requests that aren't any issue's.
  const prs = listed.prs?.map((p) => ({ pr: p.number, title: p.title, branch: p.branch }));

  return ways.map((way) => ({
    ...way,
    label,
    help,
    card: chatCardOf(way.name, id)?.card ?? false,
    ...(names ? { apps: names } : {}),
    ...(prs ? { prs } : {}),
  }));
}

// What the session may ask for now, and the
// open threads it may resolve.
export async function pageActions(person: Person, row: Pick<ChatAction, 'item' | 'repo'>): Promise<Read> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const ctx = await itemContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };

  const { actions } = await offeredTo(ctx, { login: person.session.login, access: person.access });
  const offered = actions.flatMap(askedWith);
  const files = actions.some((a) => a.id === 'resolve-thread') ? await filesContext(person.access, row.item) : null;
  const threads = (files?.files.threads ?? [])
    .filter((t) => !t.isResolved)
    .map((t) => ({ thread: t.id, path: t.path, line: t.line, author: t.comments[0]?.author ?? '', text: (t.comments[0]?.body ?? '').slice(0, 300) }));

  return { result: { actions: offered, threads } };
}
