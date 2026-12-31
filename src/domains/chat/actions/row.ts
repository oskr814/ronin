import { CHAT_ACTION_OF, isChatAction, isWorkspaceItem, ITEM_ACT, NAMES_ITEM } from '@platform/actions/catalog/chat.js';
import { DASHBOARD_API } from '@platform/actions/catalog/chat/dashboard-api.js';
import { dashboardWrite } from '@platform/actions/catalog/chat/dashboard-writes.js';
import { GITHUB } from '@platform/actions/catalog/reads.js';
import { githubWrite } from '@platform/actions/github-write.js';
import type { ValidAction } from '@platform/actions/catalog.js';
import type { ChatOffer } from '../types.js';
import { GITHUB_WRITE, RONIN_WRITE } from './store.js';

// What the session leaves for the API of what the agent asked for (#1652):
// the page's own id and input, whichever way it was asked.

export interface AskedRow {
  id: string;
  input: Record<string, unknown>;
  // Of a write by an API's paths: what it did, for the answer's steps.
  step?: string;
}

export function rowOf(action: ValidAction): AskedRow {
  const input = action.input as Record<string, unknown>;
  if (action.name === ITEM_ACT) {
    const { action: id, ...given } = action.input;

    return { id, input: given };
  }
  if (action.name === GITHUB) return { id: GITHUB_WRITE, input, step: githubWrite(action.input.method, action.input.path, action.input.body).did };
  if (action.name === DASHBOARD_API && action.input.method !== 'GET') {
    const write = dashboardWrite(action.input.method, action.input.path, action.input.body);

    return write.kind === 'api'
      ? { id: RONIN_WRITE, input, step: write.did }
      : { id: write.action, input: { ...write.input, item: write.item }, step: 'Escribió en el tablero' };
  }

  return { id: (isChatAction(action.name) && CHAT_ACTION_OF[action.name]?.action) || action.name, input };
}

// The item it's asked on: the one the page offers it for. What says which item
// is aimed by the API, which checks that page's list; until then, the
// conversation's (#1667). One its page doesn't offer goes too, for the API to
// say why; not in the workspace's chat, where there's no page to ask.
export function itemFor(asked: { offered: readonly ChatOffer[] }, name: string, id: string, input: Record<string, unknown>): string | undefined {
  const offered = (action: string) => asked.offered.find((o) => o.action === action)?.item;
  const here = offered(DASHBOARD_API);
  if (name === GITHUB || name === DASHBOARD_API || (NAMES_ITEM.has(name) && typeof input.item === 'string')) return here;

  return offered(id) ?? (NAMES_ITEM.has(name) && here && !isWorkspaceItem(here) ? here : undefined);
}
