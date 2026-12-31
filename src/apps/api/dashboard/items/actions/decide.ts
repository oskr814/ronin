import type { MergeReadiness } from '@domains/develop/merge.js';
import { config } from '@platform/config/config.js';
import { sameIdentity, type IdentityRef } from '@platform/integrations/contract/common.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { toAskAgain } from '../reviewers.js';
import type { Discussion, ListedAction } from '../types.js';

// What a person decides on a pull request (#1081): approving it or a spec,
// asking for changes, merging or closing it, resolving its threads. In the item's list
// like the rest, so the page, what runs it and the chat go by the same rules.
// Running them is decision.ts and files-actions.ts.

export type DecideId =
  'approve' | 'request-changes' | 'merge' | 'close-pr' | 'ask-again' | 'to-draft' | 'to-ready' | 'edit-pr' | 'resolve-thread' | 'reply-comment';

export interface ActionPerson {
  // With the repo's `acciones` permission.
  can: boolean;
  // Their account in the repo's integration; null until they connect it:
  // the actions are offered, and running one asks to connect it.
  identity: IdentityRef | null;
  // The account ronin writes with: theirs too in a personal install.
  ronin: IdentityRef | null;
  // What's approved in ronin is merged over the base's rules (the repo's mergeAsAdmin).
  overRules?: boolean;
  // Whether the account ronin writes with leaves room for auto-merge
  // (develop/sweep-merges.ts); without it, what the installation says.
  autoMerge?: boolean;
  // Whether the host has its own (#1667), for what isn't a slice of ronin's.
  nativeAutoMerge?: boolean;
}

const isOwn = (pr: Discussion, person: ActionPerson) => sameIdentity(pr.authorRef ?? null, person.identity);

// Opened by another person: merging it, now or with the auto-merge, asks to
// confirm whose it is (#1667), and approving it doesn't ask for its merge.
// ronin's own are anyone's who may act, and so is one whose author the
// integration doesn't say (a deleted account): nobody else would merge it.
export function isSomeoneElses(pr: Pick<Discussion, 'author' | 'authorRef'>, { identity, ronin }: Pick<ActionPerson, 'identity' | 'ronin'>): boolean {
  if (!pr.authorRef || sameIdentity(pr.authorRef, identity)) return false;

  return ronin ? !sameIdentity(pr.authorRef, ronin) : !sameLogin(pr.author, config.githubLogin);
}

// The integration doesn't let an author approve their own; where ronin
// writes with their account, the approval stays in ronin (#658). It's worth
// nothing where the base asks for someone else's, which is when the
// integration has a verdict, unless ronin merges over that rule.
const approvesHere = (person: ActionPerson) => sameIdentity(person.identity, person.ronin);
const needsOther = (pr: Discussion, person: ActionPerson) => Boolean(pr.reviewDecision) && !person.overRules;

// Approved, and nobody asking for changes (#1170). Where the base has no rule
// about reviews, the integration decides nothing and the reviews say it.
export function isApproved(pr: Pick<Discussion, 'reviewDecision' | 'decisions'>): boolean {
  if (pr.reviewDecision) return pr.reviewDecision === 'APPROVED';

  const standing = (pr.decisions ?? []).map((d) => d.state);

  return standing.includes('APPROVED') && !standing.includes('CHANGES_REQUESTED');
}

// Why it isn't offered, for who asks for it anyway; null when it is.
// `merge`: whether the PR can be merged now, null when it isn't known.
export function refusalOf(id: DecideId, pr: Discussion, person: ActionPerson, merge: MergeReadiness | null = null): string | null {
  if (pr.state !== 'OPEN') return 'El pull request ya no está abierto.';
  if (id === 'resolve-thread') return pr.threads?.some((t) => !t.isResolved) ? null : 'El pull request no tiene conversaciones sin resolver.';
  // Answering a comment (#1080): from the chat, whoever may act on an open PR.
  if (id === 'reply-comment')
    return pr.comments.length || pr.reviews?.some((r) => r.body) || pr.threads?.length ? null : 'El pull request no tiene comentarios que responder.';
  if (id === 'to-draft') return pr.isDraft ? 'El pull request ya es un borrador.' : null;
  if (id === 'to-ready') return pr.isDraft ? null : 'El pull request ya está listo para review.';
  if (id === 'edit-pr') return null;

  if (pr.isDraft) return 'El pull request todavía es un borrador.';
  if (id === 'approve' && isOwn(pr, person) && !approvesHere(person)) return 'No puedes aprobar tu propio pull request.';
  if (id === 'approve' && isApproved(pr)) return 'El pull request ya está aprobado.';
  if (id === 'approve' && isOwn(pr, person) && needsOther(pr, person)) return 'La rama base pide la aprobación de otra persona.';
  if (id === 'ask-again' && !toAskAgain(pr, person.identity?.login).length) return 'Nadie más pidió cambios en el pull request.';
  if (id === 'request-changes' && isOwn(pr, person)) return 'No puedes pedir cambios en tu propio pull request.';
  if (id === 'merge' && !merge?.ready) return merge?.why ?? 'Todavía no se sabe si el pull request está listo para mergear.';

  return null;
}

type Written = Pick<ListedAction, 'label' | 'command' | 'help' | 'text'>;

const WRITTEN: Record<DecideId, Written> = {
  approve: { label: 'Aprobar', command: 'aprobar', help: 'Queda tu aprobación, con tu revisión pendiente si la hay.' },
  'request-changes': {
    label: 'Pedir cambios',
    command: 'pedir cambios',
    help: 'No se puede mergear hasta que lo apruebes o se descarte tu revisión.',
    text: { required: false, label: 'Qué hay que cambiar (opcional)', placeholder: 'Por ejemplo: falta el caso de un cliente sin pedidos' },
  },
  merge: { label: 'Mergear', command: 'mergear', help: 'Se mergea ahora, a tu nombre.' },
  'close-pr': {
    label: 'Cerrar',
    command: 'cerrar',
    help: 'Se cierra sin mergear, y se descarta tu revisión pendiente si la hay.',
    text: { required: false, label: 'Por qué (opcional): queda como comentario tuyo', placeholder: 'Por ejemplo: se resuelve con otro enfoque' },
  },
  'ask-again': {
    label: 'Volver a pedir review',
    command: 'volver a pedir review',
    help: 'Se le avisa a quien pidió cambios que ya puede revisar de nuevo.',
  },
  'to-draft': {
    label: 'Volver a borrador',
    command: 'volver a borrador',
    help: 'Deja de estar listo para review: no se aprueba ni se mergea hasta que lo esté.',
  },
  'to-ready': {
    label: 'Pasar a listo para review',
    command: 'pasar a listo para review',
    help: 'Deja de ser un borrador: se puede revisar, aprobar y mergear.',
  },
  'edit-pr': { label: 'Cambiar el título o la descripción', command: 'editar', help: 'El cambio queda a tu nombre.' },
  'resolve-thread': { label: 'Resolver conversación', command: 'resolver', help: 'La conversación queda resuelta, a tu nombre.' },
  'reply-comment': { label: 'Publicar', command: 'responder', help: 'Las respuestas salen a tu nombre.' },
};

const ORDER: DecideId[] = [
  'approve',
  'request-changes',
  'merge',
  'close-pr',
  'ask-again',
  'to-draft',
  'to-ready',
  'edit-pr',
  'resolve-thread',
  'reply-comment',
];

// Approving asks ronin for the merge too, but for one that can't be merged, is another person's or has no auto-merge.
function helpOf(id: DecideId, pr: Discussion, merges: boolean): string {
  const { help } = WRITTEN[id];

  return id === 'approve' && merges && pr.mergeable !== 'CONFLICTING' ? `${help} Se mergea cuando pasen los checks.` : help;
}

// `preview` is empty: none of them is a command left as a comment.
export function decideActions(pr: Discussion | undefined, person: ActionPerson, merge: MergeReadiness | null = null): ListedAction[] {
  if (!pr) return [];

  const theirs = isSomeoneElses(pr, person);
  // One's own is approved in ronin, which merges it; the rest, by auto-merge.
  const merges = !theirs && (person.autoMerge !== false || (isOwn(pr, person) && approvesHere(person)));

  return ORDER.filter((id) => refusalOf(id, pr, person, merge) === null).map((id) => ({
    id,
    ...WRITTEN[id],
    help: helpOf(id, pr, merges),
    ...(id === 'approve' && merges ? { merges } : {}),
    ...(id === 'merge' && theirs ? { theirs: pr.author } : {}),
    ...(id === 'approve' && !merges && !theirs ? { mergeByHand: true } : {}),
    target: pr.number,
    preview: '',
  }));
}
