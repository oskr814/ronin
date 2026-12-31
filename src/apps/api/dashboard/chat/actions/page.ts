import { CHAT_ACTION_OF, chatActionsFor } from '@platform/actions/catalog/chat.js';
import { can } from '@domains/access/team.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { filesContext, itemContext, offeredTo } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { GONE, NO_PERMISSION } from './check.js';
import type { Read } from './reads.js';

// What the session may ask for now, and the
// open threads it may resolve.
export async function pageActions(person: Person, row: Pick<ChatAction, 'item' | 'repo'>): Promise<Read> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const ctx = await itemContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };

  const { actions } = await offeredTo(ctx, { login: person.session.login, access: person.access });
  const offered = chatActionsFor(actions.map((a) => a.id)).flatMap((name) => {
    const of = CHAT_ACTION_OF[name];
    const listed = of && actions.find((a) => a.id === of.action);

    if (!listed) return [];

    const names = listed.apps ?? listed.choices?.map((choice) => choice.name);
    // What Vincular offers to pick (#1146, 1): the repo's open pull requests that aren't any issue's.
    const prs = listed.prs?.map((p) => ({ pr: p.number, title: p.title, branch: p.branch }));

    return [{ name, label: listed.label, help: listed.help, card: of.card, ...(names ? { apps: names } : {}), ...(prs ? { prs } : {}) }];
  });
  const files = actions.some((a) => a.id === 'resolve-thread') ? await filesContext(person.access, row.item) : null;
  const threads = (files?.files.threads ?? [])
    .filter((t) => !t.isResolved)
    .map((t) => ({ thread: t.id, path: t.path, line: t.line, author: t.comments[0]?.author ?? '', text: (t.comments[0]?.body ?? '').slice(0, 300) }));

  return { result: { actions: offered, threads } };
}
