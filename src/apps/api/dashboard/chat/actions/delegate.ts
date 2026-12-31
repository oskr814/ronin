import type { Db } from '@platform/db/db.js';
import { isTrackerKey, isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { PLAN_CHAT_ACTION_OF } from '@platform/actions/catalog/chat/plan.js';
import { can } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import { moveChatAction, type ChatAction, type ChatActionCard } from '@domains/chat/actions/store.js';
import { itemContext, itemRef } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { ItemDetail, ItemRef } from '@apps/api/dashboard/items/types.js';
import { FROM_WORKSPACE, isFromWorkspace, workspaceActionsOf, workspaceIdOf } from '../workspace.js';

// Delegar a ronin from the workspace's chat: `work.delegate` names an issue
// that exists, by its tracker's key (PROJ-12) or as owner/repo#27, found as
// read.item finds it, with the access of who wrote the message. The row is
// aimed at that issue, and from there it's the item's own: its list for that
// person, its card, its confirmation and its button (check.ts, execute.ts).
// An item's chat delegates its page's issue, or the one it names (#1667). Asking for its
// spec (`work.spec`) and starting an approved one again (`retry-spec` of item.act) name
// the issue the same way, and so do a plan's parts (#1608), read or changed.
//
// An issue of Jira or Linear that ronin doesn't have yet has no repo of its
// own: with several in its workspace, `repo` says which, and without it it's
// refused, for ronin to pick it from the conversation or ask. Never the first one.

export const NO_ITEM = 'Falta el issue: su clave (PROJ-12) o dueño/nombre#27.';

export const NOT_SEEN = 'Ese issue no existe, o no está entre lo que ves en el tablero.';

export const whichRepo = (item: string, repos: string[]) => `Falta en qué repositorio se trabaja ${item}. Puede ser ${repos.join(', ')}.`;

export const notItsRepo = (repo: string, repos: string[]) => `${repo} no es un repositorio donde se pueda trabajar ese issue. Puede ser ${repos.join(', ')}.`;

export const NO_PLAN = 'Este trabajo no tiene un plan con partes.';

const ON_PLAN: string[] = Object.values(PLAN_CHAT_ACTION_OF).map((of) => of.action);

// The ones that name an issue.
const ON_NAMED = new Set(['assign', 'spec', 'retry-spec', ...ON_PLAN]);

// What item.act and the API's writes keep in `from` once aimed at another item (#1652).
const FROM_ELSEWHERE = 'elsewhere';

const NOT_OFFERED = 'Aquí no se ofrece eso.';

const GITHUB_REF = /^[\w.-]+\/[\w.-]+#\d+$/;

// The workspaces whose issues are Jira's or Linear's, among the ones whose
// repos the person sees: the conversation's first.
async function trackerSlugs(db: Db, workspace: string, person: Person): Promise<string[]> {
  const seen = new Set((await visibleRepos(person.access)).map((r) => r.productRepo));
  const rows = await db
    .selectFrom('workspaces')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .select(['workspaces.id', 'workspaces.slug', 'projects.repo'])
    .where('connections.integration', '!=', 'github')
    .where('connections.disabled_at', 'is', null)
    .orderBy('workspaces.id')
    .execute();
  const ours = rows.filter((r) => seen.has(r.repo)).sort((a, b) => Number(b.id === workspace) - Number(a.id === workspace));

  return [...new Set(ours.map((r) => r.slug))];
}

interface Target {
  item: string;
  repo: string;
  // The repos it can be worked in, when ronin doesn't have it yet.
  pending?: string[];
}

const targetOf = (item: string, ctx: { entry: { productRepo: string }; ref: ItemRef }): Target => ({
  item,
  repo: ctx.entry.productRepo,
  ...(ctx.ref.kind === 'work' && ctx.ref.pending ? { pending: ctx.ref.pending.repos } : {}),
});

// The issue's dashboard id and its repo, or null when the person doesn't see it.
async function found(db: Db, workspace: string, given: string, person: Person): Promise<Target | null> {
  const ids = GITHUB_REF.test(given)
    ? [given]
    : isTrackerKey(given)
      ? (await trackerSlugs(db, workspace, person)).map((slug) => `${slug}/${given.toUpperCase()}`)
      : [];
  for (const id of ids) {
    const ctx = await itemRef(person.access, id);
    if (ctx) return targetOf(id, ctx);
  }

  return null;
}

// The item a read names (reads.ts), as people write it or by its id in the
// dashboard, and the repository its page is in.
export async function findItem(db: Db, given: string, person: Person): Promise<{ item: string; repo: string } | null> {
  if (GITHUB_REF.test(given) || isTrackerKey(given)) return found(db, '', given, person);
  const ctx = await itemRef(person.access, given);

  return ctx && targetOf(given, ctx);
}

// Whether what an item's chat names is its own page's issue.
function isOwn(row: Pick<ChatAction, 'item' | 'repo'>, given: string): boolean {
  const id = given.startsWith('#') ? `${row.repo}${given}` : given;
  const item = row.item.toLowerCase();

  return id.toLowerCase() === item || (isTrackerKey(given) && item.endsWith(`/${given.toLowerCase()}`));
}

// The repo it's worked in: the one named, or the only one there is.
function repoOf(target: Target, named: unknown, person: Person): { repo: string } | { why: string } {
  const all = target.pending ?? [target.repo];
  if (typeof named === 'string') return all.includes(named) ? { repo: named } : { why: notItsRepo(named, all) };

  const own = all.filter((repo) => can(person.access, repo, 'acciones'));
  if (own.length > 1) return { why: whichRepo(target.item.split('/').pop()!, own) };

  return { repo: own[0] ?? target.repo };
}

const givenOf = (row: ChatAction) => (typeof row.input.item === 'string' ? row.input.item.trim() : '');

// The row aimed at the issue it names, or why not. Null when it isn't
// there to take any more. What doesn't name one goes on as it is.
export async function aimIssue(db: Db, row: ChatAction, person: Person): Promise<{ row: ChatAction } | { why: string } | null> {
  if (!ON_NAMED.has(row.action)) return { row };

  const given = givenOf(row);
  if (!isWorkspaceItem(row.item)) {
    if (given && !isOwn(row, given)) return aimNamed(db, row, person, '', given.startsWith('#') ? `${row.repo}${given}` : given);
    // Its page asks for a spec in its own repo, without choosing one (aimPage).
    if (row.action !== 'assign' && row.input.repo === undefined) return { row };
    // A GitHub issue is in its own repo: there's nothing to read.
    if (GITHUB_REF.test(row.item)) return aimAt(db, row, { item: row.item, repo: row.repo }, person);
    const ctx = await itemRef(person.access, row.item);

    // Gone: its check says so.
    return ctx ? aimAt(db, row, targetOf(row.item, ctx), person) : { row };
  }
  if (!given) return { why: NO_ITEM };

  const workspace = workspaceIdOf(row.item);
  if (!(await workspaceActionsOf(db, workspace, person.access)).some((a) => a.id === row.action)) return { why: NOT_OFFERED };

  return aimNamed(db, row, person, workspace, given);
}

// At an issue that isn't its conversation's: `workspace`, whose tracker is looked at first.
async function aimNamed(db: Db, row: ChatAction, person: Person, workspace: string, given: string): Promise<{ row: ChatAction } | { why: string } | null> {
  const target = await found(db, workspace, given, person);
  if (!target) return { why: NOT_SEEN };
  // One ronin doesn't have yet has no plan, whatever its repo.
  if (target.pending && ON_PLAN.includes(row.action)) return { why: NO_PLAN };

  // `from` keeps where it was asked, for its card and its retries: the agent can't pass it (the schema is strict).
  return aimAt(db, row, target, person, { from: FROM_WORKSPACE });
}

// `repo` stays in what it's asked with only when there was one to pick: the page's button takes it then.
async function aimAt(
  db: Db,
  row: ChatAction,
  target: Target,
  person: Person,
  more: Record<string, unknown> = {},
): Promise<{ row: ChatAction } | { why: string } | null> {
  const picked = repoOf(target, row.input.repo, person);
  if ('why' in picked) return picked;

  const { repo: _, ...asked } = row.input;
  const input = { ...asked, ...more, ...(target.pending ? { repo: picked.repo } : {}) };
  const aimed = await moveChatAction(db, row.id, ['asking'], 'asking', { item: target.item, repo: picked.repo, input });

  return aimed && { row: aimed };
}

// Whether it says which item, any the person sees (#1652): what delegates or changes a plan has its own rules (aimIssue).
export const namesItem = (row: ChatAction) => givenOf(row) !== '' && !ON_NAMED.has(row.action);

// The row aimed at that item: from there it's that page's list that counts,
// for that person. The one of its own conversation stays as it is.
export async function aimItem(db: Db, row: ChatAction, person: Person): Promise<{ row: ChatAction } | { why: string } | null> {
  const { item: _, ...input } = row.input;
  const given = givenOf(row);
  const target = isOwn(row, given) ? { item: row.item, repo: row.repo } : await findItem(db, given.startsWith('#') ? `${row.repo}${given}` : given, person);
  if (!target) return { why: NOT_SEEN };

  const from = target.item === row.item ? {} : { from: FROM_ELSEWHERE };
  const aimed = await moveChatAction(db, row.id, ['asking'], 'asking', { item: target.item, repo: target.repo, input: { ...input, ...from } });

  return aimed && { row: aimed };
}

type ItemContext = NonNullable<Awaited<ReturnType<typeof itemContext>>>;

// The row in its page's repo. An issue of another tracker that ronin doesn't
// have yet has its page in one of its workspace's, which changes when its
// project gets known, and its conversation keeps the one it was opened with.
// What names its repo says its own (aimIssue). Null when it isn't there to take any more.
export async function aimPage(db: Db, row: ChatAction, person: Person): Promise<ChatAction | null> {
  if (row.action === 'assign' || row.input.repo !== undefined || isWorkspaceItem(row.item) || GITHUB_REF.test(row.item)) return row;

  const ctx = await itemRef(person.access, row.item);
  const own = ctx?.entry.productRepo;
  if (!own || own === row.repo || ctx.ref.kind !== 'work' || !ctx.ref.pending?.repos.includes(row.repo)) return row;

  return moveChatAction(db, row.id, ['asking'], 'asking', { repo: own });
}

// The issue in the repo it's worked in, which may not be its page's
// while ronin doesn't have it. Null when it's not one of its.
export async function inItsRepo(ctx: ItemContext, row: ChatAction, person: Person): Promise<ItemContext | null> {
  if (ctx.entry.productRepo === row.repo) return ctx;
  if (!ON_NAMED.has(row.action) || ctx.ref.kind !== 'work' || !ctx.ref.pending?.repos.includes(row.repo)) return null;
  const entry = (await visibleRepos(person.access)).find((r) => r.productRepo === row.repo);

  return entry ? { ...ctx, entry } : null;
}

// Whether it's done on another item than its conversation's.
export const isElsewhere = (row: Pick<ChatAction, 'action' | 'input'>) =>
  row.input.from === FROM_ELSEWHERE || (ON_NAMED.has(row.action) && isFromWorkspace(row));

// That name on a card whose action makes its own (the preview's variables, the findings).
export async function withNamed(row: ChatAction, person: Person, card: ChatActionCard): Promise<ChatActionCard> {
  if (card.item || !isElsewhere(row)) return card;
  const ctx = await itemContext(person.access, row.item);
  const item = ctx ? namedItem(row, ctx.detail) : undefined;

  return item ? { ...card, item } : card;
}

// What the card names when it isn't its conversation's: the issue's title, linking to its page.
export function namedItem(row: ChatAction, detail: Pick<ItemDetail, 'issue' | 'work' | 'pr'>): { id: string; title: string } | undefined {
  if (!isElsewhere(row)) return undefined;
  const pr = detail.pr && row.item === `${row.repo}#${detail.pr.number}` ? detail.pr.title : undefined;

  return { id: row.item, title: pr ?? detail.issue?.title ?? detail.work?.title ?? row.item };
}
