import { CHAT_ACTION_OF, isChatAction, ITEM_ACT } from '@platform/actions/catalog/chat.js';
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
// is aimed by the API, which checks that page's list; until then, the conversation's.
export function itemFor(asked: { offered: readonly ChatOffer[] }, name: string, id: string, input: Record<string, unknown>): string | undefined {
  const offered = (action: string) => asked.offered.find((o) => o.action === action)?.item;
  const aimed = name === GITHUB || name === DASHBOARD_API || (name === ITEM_ACT && typeof input.item === 'string');

  return aimed ? offered(DASHBOARD_API) : offered(id);
}
