import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';

// What one message asked for on several items (#1673), as one card: which
// cards go together, a row for each item, and what it says. On the server
// each is its own, with its commit and how it ended.

interface Said {
  // Its verb, and what goes before the items: «Activar el auto-merge de 6…».
  verb: string;
  joint?: 'de' | 'en';
  on: 'change' | 'issue';
  // While it goes on.
  doing?: string;
  // How they end. «*»: the ending, by how many and their article («aprobado», «aprobadas»).
  done: string;
}

const STARTED = 'en marcha';

const SAID: Record<string, Said> = {
  approve: { verb: 'Aprobar', on: 'change', doing: 'Aprobando…', done: 'aprobad*' },
  'request-changes': { verb: 'Pedir cambios', joint: 'en', on: 'change', done: 'con cambios pedidos' },
  merge: { verb: 'Mergear', on: 'change', doing: 'Mergeando…', done: 'mergead*' },
  'auto-merge-on': { verb: 'Activar el auto-merge', joint: 'de', on: 'change', done: 'con auto-merge' },
  'auto-merge-off': { verb: 'Desactivar el auto-merge', joint: 'de', on: 'change', done: 'sin auto-merge' },
  'reply-comment': { verb: 'Responder', joint: 'en', on: 'change', done: 'con respuesta' },
  'resolve-conflicts': { verb: 'Resolver los conflictos', joint: 'de', on: 'change', done: STARTED },
  'rerun-checks': { verb: 'Relanzar los checks fallidos', joint: 'de', on: 'change', done: STARTED },
  'internal-review': { verb: 'Pedir la review interna', joint: 'de', on: 'change', done: STARTED },
  'close-pr': { verb: 'Cerrar', on: 'change', doing: 'Cerrando…', done: 'cerrad*' },
  assign: { verb: 'Delegar', on: 'issue', doing: 'Delegando…', done: 'delegad*' },
  spec: { verb: 'Pedir un spec', joint: 'de', on: 'issue', done: STARTED },
  'approve-spec': { verb: 'Aprobar el spec', joint: 'de', on: 'issue', done: 'con el spec aprobado' },
  'retry-spec': { verb: 'Volver a intentar el spec', joint: 'de', on: 'issue', done: STARTED },
  spike: { verb: 'Investigar', on: 'issue', done: STARTED },
  prototype: { verb: 'Prototipar', on: 'issue', done: STARTED },
  unblock: { verb: 'Retomar', on: 'issue', done: 'retomad*' },
  'pause-work': { verb: 'Pausar', on: 'issue', done: 'en pausa' },
  'resume-work': { verb: 'Reanudar', on: 'issue', done: 'reanudad*' },
  'cancel-run': { verb: 'Cancelar la corrida', joint: 'de', on: 'issue', done: 'sin corrida' },
  'finish-work': { verb: 'Cerrar como hecho', on: 'issue', done: 'cerrad*' },
  'discard-work': { verb: 'Descartar', on: 'issue', done: 'descartad*' },
  'close-issue': { verb: 'Cerrar', on: 'issue', doing: 'Cerrando…', done: 'cerrad*' },
};

// The item a card is done on; '' for the page's own, which it doesn't name.
export const targetOf = (card: ChatActionView): string => card.on ?? card.item?.id ?? '';

// What's held, asks for something or waits for one click of its own stays a card.
const joins = (card: ChatActionView) =>
  card.action in SAID &&
  card.after !== null &&
  card.status !== 'held' &&
  !card.fields &&
  !card.findings &&
  !card.other &&
  (card.status !== 'pending' || Boolean(card.theirs));

const targets = (cards: ChatActionView[]) => new Set(cards.map(targetOf));
const sameOnes = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((one) => b.has(one));

// The cards one message left, in the order each thing was asked first: those
// of an action on several items go together, and two actions on the same ones too.
export function gather(cards: ChatActionView[]): ChatActionView[][] {
  const groups: Array<{ key: string; cards: ChatActionView[] }> = [];
  for (const card of cards) {
    // What waits for a confirmation isn't mixed with what's done at once.
    const key = joins(card) ? `${card.action} ${card.theirs ? 'theirs' : ''} ${card.askedBy}` : `card ${card.id}`;
    const group = groups.find((g) => g.key === key);
    if (group) group.cards.push(card);
    else groups.push({ key, cards: [card] });
  }

  const out: ChatActionView[][] = [];
  for (const { cards: these } of groups) {
    const on = targets(these);
    if (on.size < 2) {
      out.push(...these.map((card) => [card]));
      continue;
    }

    const same = these[0]!.theirs ? undefined : out.find((g) => !g[0]!.theirs && g[0]!.askedBy === these[0]!.askedBy && sameOnes(targets(g), on));
    if (same) same.push(...these);
    else out.push([...these]);
  }

  return out;
}

export type RowState = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Row {
  target: string;
  // Its title, when some card names it.
  title: string;
  // One for each action, as it stands: tried again, the last one.
  cards: ChatActionView[];
  state: RowState;
}

const OVER = new Set(['failed', 'stale', 'replaced', 'cancelled']);
const FAILED = new Set<string>(['failed', 'stale', 'refused']);

function stateOf(cards: ChatActionView[], going: ReadonlySet<string>): RowState {
  const is = (test: (card: ChatActionView) => boolean) => cards.some(test);
  if (is((c) => going.has(c.id) || c.status === 'running')) return 'running';
  if (is((c) => FAILED.has(c.status))) return 'failed';
  if (is((c) => c.status === 'pending')) return 'pending';

  return is((c) => c.status === 'cancelled' || c.status === 'replaced') ? 'cancelled' : 'done';
}

// `going`: the ones just confirmed or tried again, until the server says more.
export function rowsOf(cards: ChatActionView[], going: ReadonlySet<string> = new Set()): Row[] {
  return [...targets(cards)].map((target) => {
    const all = cards.filter((card) => targetOf(card) === target);
    const now = all.filter((card, i) => !(OVER.has(card.status) && all.slice(i + 1).some((later) => later.action === card.action)));

    return { target, title: all.find((card) => card.item)?.item?.title ?? all[0]!.title, cards: now, state: stateOf(now, going) };
  });
}

const actionsOf = (cards: ChatActionView[]) => [...new Set(cards.map((card) => card.action as string))];
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function termOf(cards: ChatActionView[], words: Words) {
  return words[SAID[cards[0]!.action]!.on];
}

const female = (cards: ChatActionView[], words: Words) => termOf(cards, words).a.startsWith('una ');

// «Aprobar 6 pull requests», «Aprobar y activar el auto-merge en 6 pull requests».
export function titleOf(cards: ChatActionView[], count: number, words: Words): string {
  const said = actionsOf(cards).map((action) => SAID[action]!);
  const verbs = said.map(({ verb }, i) => (i === 0 ? verb : lower(verb)));
  const last = verbs.pop()!;
  const verb = verbs.length ? `${verbs.join(', ')} ${/^i/.test(last) ? 'e' : 'y'} ${last}` : last;
  const joint = said.length === 1 ? said[0]!.joint : said.some((s) => s.joint) ? 'en' : undefined;
  const authors = new Set(cards.flatMap((card) => card.theirs?.author ?? []));
  const whose = authors.size === 1 ? ` de ${[...authors][0]}` : authors.size ? ' de otras personas' : '';

  return `${verb}${joint ? ` ${joint}` : ''} ${count} ${termOf(cards, words).many}${whose}`;
}

// «aprobados»: how so many of them end. Of two actions, «listos».
export function doneWord(cards: ChatActionView[], count: number, words: Words, action?: string): string {
  const actions = action ? [action] : actionsOf(cards);
  const done = actions.length === 1 ? SAID[actions[0]!]!.done : 'list*';
  const ending = `${female(cards, words) ? 'a' : 'o'}${count === 1 ? '' : 's'}`;

  return done.replace('*', ending);
}

export function doingWord(cards: ChatActionView[]): string {
  const actions = actionsOf(cards);

  return (actions.length === 1 ? SAID[actions[0]!]!.doing : undefined) ?? 'En curso…';
}

// «4 aprobados, 2 sin hacer».
export function summaryOf(rows: Row[], cards: ChatActionView[], words: Words): string {
  const done = rows.filter((row) => row.state === 'done').length;
  const left = rows.length - done;
  if (!done) return 'Sin hacer.';
  const ok = `${done} ${doneWord(cards, done, words)}`;

  return left ? `${ok}, ${left} sin hacer` : ok;
}

// What the fold shows: all of them, or only the ones that aren't in sight already.
export function foldOf(rest: Row[], total: number, cards: ChatActionView[], words: Words): string {
  const she = female(cards, words);
  const n = rest.length;
  const the = n === 1 ? (she ? 'la' : 'el') : she ? 'las' : 'los';
  if (n === total) return `${the} ${n}`;

  const count = n === 1 ? '' : ` ${n}`;
  if (rest.every((row) => row.state === 'done')) return `${the}${count} ${doneWord(cards, n, words)}`;

  return `${the} ${she ? 'otra' : 'otro'}${n === 1 ? '' : 's'}${count}`;
}

// Why one failed; of two actions, also the one that was done: «Aprobado. El repositorio no lo permite.»
export function whyOf(row: Row, cards: ChatActionView[], words: Words): string {
  const done = row.cards.filter((card) => card.status === 'done').map((card) => `${upper(doneWord(cards, 1, words, card.action))}.`);
  const why = row.cards.filter((card) => FAILED.has(card.status)).map((card) => card.outcome ?? 'No se pudo hacer.');

  return [...done, ...why].join(' ');
}

// The text that goes out on all of them, when it's the same.
export function commonText(rows: Row[]): { label: string; value: string } | undefined {
  const texts = rows.flatMap((row) => row.cards.flatMap((card) => card.text ?? []));

  return texts.length === rows.length && texts.every((text) => text.value === texts[0]!.value) ? texts[0] : undefined;
}
