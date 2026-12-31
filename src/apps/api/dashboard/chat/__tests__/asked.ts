import { CHAT_ACTION_OF, isChatAction, isItemAct, ITEM_ACT, type ChatActionName } from '@platform/actions/catalog/chat.js';
import { DASHBOARD_API } from '@platform/actions/catalog/chat/dashboard-api.js';
import type { WriteActionId } from '@platform/actions/catalog/chat/dashboard-writes.js';
import type { ItemActId } from '@platform/actions/catalog/chat/item-act.js';

// What the session leaves of each thing the chat may ask for (domains/chat/actions/row.ts):
// an action by its name, or one of the page's by its id, asked with item.act or the API.
export type Asked = ChatActionName | ItemActId | WriteActionId;

export function askedAs(what: Asked): { name: string; action: string } {
  if (isChatAction(what)) return { name: what, action: CHAT_ACTION_OF[what]?.action ?? what };

  return { name: isItemAct(what) ? ITEM_ACT : DASHBOARD_API, action: what };
}
