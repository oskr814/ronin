import { can } from '@domains/access/team.js';
import type { Access } from '@domains/access/types.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { workOfItems } from '@domains/chat/parts.js';
import { workItemId } from '@domains/model/keys.js';
import { nextPlan, type NextPart, type NextPlan, type PlanChange } from '@domains/model/plan-changes.js';
import { changePlan, planMark, planOf, type Plan } from '@domains/model/plan-parts.js';
import { modelWrites } from '@domains/model/writes.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { itemRef } from '@apps/api/dashboard/items/service.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { publishQuietly } from '@platform/events/bus.js';
import { notifyChange } from '@platform/events/changes.js';
import { isFromWorkspace } from '../workspace.js';
import { GONE, NO_PERMISSION } from './check.js';
import { NO_PLAN } from './delegate.js';

// The parts of a plan already made, changed from the chat (#1241): ronin
// does it at once (#1334), all that was asked or nothing (#1652), with a card
// of the parts as they are now: the model changes and the tracker follows (domains/model/plan-parts.ts). It's for the
// plan it was asked on: on one that moved, its numbers may be other parts'.

const PLAN_CHANGE = 'plan-change';

export const PLAN_READ = 'plan-read';

// What a conversation about a work with a plan offers, besides the page's.
export const PLAN_ACTIONS = [PLAN_CHANGE, PLAN_READ];

export const isPlanChange = (row: Pick<ChatAction, 'action'>) => row.action === PLAN_CHANGE;

export const isPlanRead = (row: Pick<ChatAction, 'action'>) => row.action === PLAN_READ;

// tone: keep, an answer to the agent.
const READ_AGAIN = 'El plan cambió desde que lo leíste: no se hizo nada. Vuelve a leerlo con read.plan y pide los cambios con sus números de ahora.';

export const PLAN_MOVED = 'El plan cambió desde que se pidió: no se hizo nada. Pídelo otra vez en el chat.';

// The plan of the work an item is of: its issue, a part's, or one of its pull requests.
export async function planOfItem(repo: string, item: string): Promise<Plan | null> {
  const db = getDb();
  const work = await workOfItems(db, repo, [item]);

  return work ? planOf(db, work.id) : null;
}

async function planFor(
  row: ChatAction,
  person: Person,
): Promise<{ plan: Plan; entry: NonNullable<Awaited<ReturnType<typeof itemRef>>>['entry'] } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const found = await seenItem(person.access, row);
  if (!found) return { why: GONE };
  const plan = await planOfItem(row.repo, row.item);

  return plan ? { plan, entry: found.entry } : { why: NO_PLAN };
}

async function seenItem(access: Access, row: ChatAction) {
  const found = await itemRef(access, row.item);

  return found?.entry.productRepo === row.repo ? found : null;
}

// Which plan it is, short enough for the agent to say it back.
const shownMark = (plan: Plan) => planMark(plan).slice(0, 12);

// What `read.plan` answers.
export async function readPlan(row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const found = await planFor(row, person);
  if ('why' in found) return found;
  const { parts, closed } = found.plan;

  return {
    result: {
      plan: shownMark(found.plan),
      ...(closed ? { closed } : {}),
      parts: parts.map((p) => ({ part: p.position, title: p.title, body: p.body, dependsOn: p.dependsOn, covers: p.covers, canChange: !closed && !p.started })),
    },
  };
}

// As the catalog's schema left it (catalog/chat/plan.ts).
const changesOf = (row: ChatAction) => row.input.changes as PlanChange[];

// The spec the plan is of, which the card names when the workspace's chat asked (#1608).
async function specOf(row: ChatAction): Promise<ChatActionCard['item']> {
  const work = await workOfItems(getDb(), row.repo, [row.item]);

  return work?.key ? { id: workItemId(work.key, work.slug), title: work.title } : undefined;
}

const needsText = (dependsOn: number[]) =>
  dependsOn.length ? `Depende de ${dependsOn.length === 1 ? 'la parte' : 'las partes'} ${dependsOn.join(', ')}.` : 'No depende de otra parte.';

const asItWouldBe = (part: NextPart) =>
  [part.title, ...(part.body ? [part.body] : []), needsText(part.dependsOn), ...(part.covers.length ? [`Cubre ${part.covers.join(', ')} del spec.`] : [])].join(
    '\n\n',
  );

function notesOf({ parts, removed }: NextPlan): string[] {
  const moved = parts.flatMap(({ was, position }) => (was && was.position !== position ? [`la ${was.position} es la ${position}`] : []));

  return [
    ...(removed.length ? ['Lo que se quita, si tiene un issue en el tracker, se cierra sin hacerse.'] : []),
    ...(moved.length ? [`Cambian de número: ${moved.join(', ')}.`] : []),
  ];
}

// With one change, the card is that part's.
function cardFor(next: NextPlan, changes: PlanChange[]): ChatActionCard {
  const notes = notesOf(next);
  const changed = next.parts.filter((p) => p.changed);

  if (changes.length === 1) {
    const [part] = changed;
    if (!part) return { title: `Quitar la parte ${next.removed[0]!.position}: ${next.removed[0]!.title}`, button: 'Quitar la parte', notes };
    if (!part.was)
      return {
        title: `Agregar la parte ${part.position}: ${part.title}`,
        button: 'Agregar la parte',
        text: { label: 'La parte nueva', value: asItWouldBe(part) },
        notes,
      };

    return {
      title: `Cambiar la parte ${part.position}: ${part.was.title}`,
      button: 'Cambiar la parte',
      text: { label: 'Cómo queda', value: asItWouldBe(part) },
      notes,
    };
  }

  const said = [
    ...changed.map((p) => `**${p.was ? `Parte ${p.position}` : `Parte ${p.position}, nueva`}**\n\n${asItWouldBe(p)}`),
    ...next.removed.map((p) => `**Se quita la que era la parte ${p.position}**\n\n${p.title}`),
  ];

  return {
    title: `Cambiar el plan: ${changes.length} cambios`,
    button: 'Cambiar el plan',
    text: { label: 'Cómo queda', value: said.join('\n\n---\n\n') },
    notes,
  };
}

// The card, and the plan it was asked on: what the row keeps where others keep the commit.
export async function planChangeCard(row: ChatAction, person: Person): Promise<{ card: ChatActionCard; mark: string } | { why: string }> {
  const found = await planFor(row, person);
  if ('why' in found) return found;
  // Its numbers are the plan's as it was read: on another one, they may be other parts'.
  if (shownMark(found.plan) !== row.input.plan) return { why: READ_AGAIN };
  const next = nextPlan(found.plan, changesOf(row));
  if ('why' in next) return next;
  const item = isFromWorkspace(row) ? await specOf(row) : undefined;

  return { card: { ...cardFor(next, changesOf(row)), ...(item ? { item } : {}) }, mark: planMark(found.plan) };
}

// Whether trying it again would be on another plan than the one it was asked on.
export async function planMoved(row: ChatAction): Promise<boolean> {
  const plan = await planOfItem(row.repo, row.item);

  return !plan || planMark(plan) !== row.headSha;
}

export async function runPlanChange(row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const found = await planFor(row, person);
  if ('why' in found) return found;
  if (planMark(found.plan) !== row.headSha) return { why: PLAN_MOVED };

  try {
    await withActiveRepo(found.entry, () => changePlan(modelWrites('dashboard'), found.plan, changesOf(row), person.session.login));
  } catch (error) {
    // The rules again, on the plan as it was when it got there.
    if (error instanceof DomainError) return { why: error.message };
    throw error;
  }
  // The list of parts, in every page that shows it.
  notifyChange({ type: 'github', repo: row.repo, wait: true });
  publishQuietly(getDb(), { type: 'page', repo: row.repo, list: true });

  // The plan as it is now, for another change without reading it again.
  const now = await planOfItem(row.repo, row.item);

  return { result: now ? { plan: shownMark(now), parts: now.parts.map((p) => ({ part: p.position, title: p.title, dependsOn: p.dependsOn })) } : {} };
}
