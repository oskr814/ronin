import { sameLogin } from '@apps/dashboard/src/lib/item.js';
import type { Icon, Tone } from '@apps/dashboard/src/lib/ReviewMark.js';
import type { Doc, ItemPage } from '@apps/dashboard/src/pages/item/model.js';

// What the card of a pull request's review says (ReviewCard.tsx).

export type Reviewer = NonNullable<Doc['reviewers']>[number];
interface Check {
  outcome: 'passed' | 'pending' | 'failed';
}
type Checks = Check[];

type Held = NonNullable<NonNullable<ItemPage['item']['pr']>['held']>;

// `since`: how long it waits, for one that waits for someone.
interface Standing extends Said {
  since?: string;
}

interface Said {
  tone: Tone;
  icon: Icon;
  text: string;
}

// On its PR's tab, while it's open. A spec's page tells of its parts.
export function showsReviewCard(v: ItemPage): boolean {
  const d = v.detail?.data;

  return v.doc === 'pr' && d?.pr?.state === 'OPEN';
}

export const CHECKED: Record<Check['outcome'], Said> = {
  passed: { tone: 'ok', icon: 'done', text: 'Pasó' },
  pending: { tone: 'warn', icon: 'waiting', text: 'Corriendo' },
  failed: { tone: 'crit', icon: 'failed', text: 'Falló' },
};

// Up to these, one mark each in the bar; more, one stretch per outcome.
const MARKS = 8;
// Up to these, all of them listed; more, the ones that passed in one line.
const LISTED = 4;
const WORST_FIRST: Check['outcome'][] = ['failed', 'pending', 'passed'];

// A pull request's checks, whatever their number: how many passed, the bar,
// what's listed (what fails first) and what's folded.
export function checksOf<C extends Check>(checks: C[]) {
  const by = WORST_FIRST.map((outcome) => ({ outcome, of: checks.filter((c) => c.outcome === outcome) })).filter((g) => g.of.length);
  const sorted = by.flatMap((g) => g.of);
  const passed = checks.filter((c) => c.outcome === 'passed');
  const folds = checks.length > LISTED && passed.length > 1;

  return {
    label: `Checks ${passed.length}/${checks.length}`,
    worst: by[0]?.outcome ?? 'passed',
    bar:
      checks.length > MARKS
        ? by.map((g) => ({ tone: CHECKED[g.outcome].tone, size: g.of.length }))
        : sorted.map((c) => ({ tone: CHECKED[c.outcome].tone, size: 1 })),
    listed: folds ? sorted.filter((c) => c.outcome !== 'passed') : sorted,
    folded: folds ? passed : [],
  };
}

export const SAID: Record<Reviewer['state'], Said> = {
  changes: { tone: 'crit', icon: 'changes', text: 'Cambios solicitados' },
  waiting: { tone: 'warn', icon: 'waiting', text: 'Pendiente' },
  approved: { tone: 'ok', icon: 'done', text: 'Aprobó' },
  commented: { tone: 'idle', icon: 'commented', text: 'Comentó' },
};

function names(reviewers: Reviewer[]): string {
  const all = reviewers.map((r) => r.name);

  return all.length > 2 ? `${all[0]} y ${all.length - 1} más` : all.join(' y ');
}

// The one that has waited the longest.
function sinceOf(waiting: Reviewer[]): { since?: string } {
  const [since] = waiting.flatMap((r) => r.since ?? []).sort();

  return since ? { since } : {};
}

const NOBODY_ASKED = 'Falta la review de otra persona';

// Its mark, while whom to ask is chosen.
export const NOT_ASKED = { tone: 'warn', icon: 'waiting' } as const;

// Nobody's review is asked yet. On one's own it's the first step while it's
// open, whatever else holds it back (its checks, a conflict) and also when
// they may approve it themself (a personal install).
export function missingReview(doc: Doc, standing: Pick<Standing, 'text'>, me: string): boolean {
  if (doc.isDraft || doc.staleApproval || doc.reviewers?.some((r) => r.state !== 'commented')) return false;
  if (doc.reviewDecision === 'APPROVED' || doc.reviewDecision === 'CHANGES_REQUESTED') return false;

  return standing.text === NOBODY_ASKED || sameLogin(doc.author, me);
}

// What holds the merge of an approved one. The integration doesn't say which
// rule: the conversations left to resolve are told, as what's known of it.
function heldText(doc: Doc, held: Held): string {
  const base = doc.baseRefName ?? 'la base';
  if (held === 'behind') return `Aprobado, falta poner la rama al día con ${base}`;

  const open = (doc.threads ?? []).filter((t) => !t.isResolved).length;
  if (open) return `Aprobado, con ${open} ${open === 1 ? 'conversación' : 'conversaciones'} sin resolver`;

  return `Aprobado, pero las reglas de ${base} todavía no dejan mergearlo`;
}

// Where it stands, by what holds it back first. `held`: what the base's rules still ask for. `me`: whoever looks at it;
// `approves`: they may approve it; `team`: it waits for a team they're in.
export function standingOf(doc: Doc, checks: Checks, { me, approves, team = false }: { me: string; approves: boolean; team?: boolean }, held?: Held): Standing {
  const reviewers = doc.reviewers ?? [];
  const of = (state: Reviewer['state']) => reviewers.filter((r) => r.state === state);
  const waiting = of('waiting');
  const failed = checks.filter((c) => c.outcome === 'failed').length;

  if (doc.mergeable === 'CONFLICTING') return { tone: 'crit', icon: 'failed', text: `Conflictos con ${doc.baseRefName ?? 'la base'}` };
  if (of('changes').length || (doc.reviewDecision === 'CHANGES_REQUESTED' && !waiting.length))
    return { tone: 'crit', icon: 'changes', text: 'Cambios solicitados' };
  if (failed) return { tone: 'crit', icon: 'failed', text: failed === 1 ? 'Un check falla' : `${failed} checks fallan` };

  const approved = doc.reviewDecision ? doc.reviewDecision === 'APPROVED' : of('approved').length > 0 && !waiting.length;
  if (approved) {
    if (checks.some((c) => c.outcome === 'pending')) return { tone: 'warn', icon: 'waiting', text: 'Aprobado, faltan los checks' };

    return held ? { tone: 'warn', icon: 'waiting', text: heldText(doc, held) } : { tone: 'ok', icon: 'done', text: 'Aprobado' };
  }

  if (doc.isDraft) return { tone: 'idle', icon: 'waiting', text: 'En borrador' };
  if (doc.staleApproval) return { tone: 'warn', icon: 'waiting', text: 'Falta aprobar los commits nuevos' };

  const mine = waiting.find((r) => (r.team ? team : r.name.toLowerCase() === me.toLowerCase()));
  if (mine || (approves && !waiting.length)) return { tone: 'warn', icon: 'waiting', text: 'Pendiente tu review', ...sinceOf(mine ? [mine] : []) };
  if (waiting.length) return { tone: 'warn', icon: 'waiting', text: `Esperando review de ${names(waiting)}`, ...sinceOf(waiting) };

  return { tone: 'warn', icon: 'waiting', text: NOBODY_ASKED };
}
