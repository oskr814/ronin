import { getDb } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { send } from '../send.js';
import { changeOf } from '../view.js';
import { itemViewed } from '../viewed.js';
import { GONE, NO_PERMISSION } from './check.js';
import { isElsewhere } from './delegate.js';

// A change to the code of a pull request that isn't the conversation's
// (#1667): done in its own chat, which has its branch's workshop, at once: the
// person's message there, in Cambiar, as if they had written it on its page.

export const isPrChange = (row: Pick<ChatAction, 'action'>) => row.action === 'pr-change';

// tone: keep, an answer to the agent.
const HERE = 'Ese es el pull request de esta conversación: el cambio se hace aquí, en un turno de Cambiar.';

const textOf = (row: ChatAction) => (typeof row.input.text === 'string' ? row.input.text : '');

const viewerOf = (person: Person) => ({ access: person.access, login: person.session.login });

async function refusedFor(row: ChatAction, person: Person): Promise<string | null> {
  if (!can(person.access, row.repo, 'acciones')) return NO_PERMISSION;
  if (!isElsewhere(row)) return HERE;

  const what = await itemViewed(viewerOf(person), getDb(), row.item);
  if (what?.entry?.productRepo !== row.repo) return GONE;
  const change = changeOf(what, true);

  return change.allowed ? null : (change.reason ?? GONE);
}

export async function prChangeCard(row: ChatAction, person: Person): Promise<{ card: ChatActionCard } | { why: string }> {
  const why = await refusedFor(row, person);
  if (why) return { why };

  return {
    card: {
      title: `Cambio en ${row.item.slice(row.item.lastIndexOf('/') + 1)}`,
      button: 'Pedir el cambio',
      text: { label: 'Qué cambiar', value: textOf(row) },
      notes: ['Se hace en su propio chat.'],
    },
  };
}

// The same message however many times it's tried.
export async function runPrChange(row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const why = await refusedFor(row, person);
  if (why) return { why };

  const sent = await send(viewerOf(person), null, {
    fields: { clientId: `card-${row.id}`, text: textOf(row), mode: 'change', refs: '[]', item: row.item },
    files: [],
  });

  return { result: { said: 'Pedido en su chat.', message: `${sent.conversation}:${sent.n}` } };
}
