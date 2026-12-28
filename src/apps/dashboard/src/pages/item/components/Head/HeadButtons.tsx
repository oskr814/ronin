import type { ReactNode } from 'react';
import { useSession, useShellVersion, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { deciding } from '@apps/dashboard/src/pages/item/Decide.js';
import { sameLogin, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { reviewLabel } from '@apps/dashboard/src/pages/item/Review.js';
import { othersAsked } from '@apps/dashboard/src/pages/reviews/turn.js';
import { ActionsMenu } from '../Actions/ActionsMenu.js';
import type { HeadAction } from './next.js';

// The head's buttons: the next step, filled and first, and Acciones with the
// rest. What each one does is the page's (Item.tsx).

// The actions the list doesn't have, since they aren't asked of the server:
// finishing a review, or importing the issue.
export function useOwnActions(v: ItemPage | null): HeadAction[] {
  const w = useWords()(v?.item.repo ?? '');
  const session = useSession();
  const snap = useSnapshot();
  const { install } = snap;
  if (!v) return [];
  const own: HeadAction[] = [];
  const pending = v.files.pending.length;

  if (v.draftReview || (pending > 0 && v.heads.length > 0))
    own.push({
      id: pending ? 'review' : 'start-review',
      label: pending ? `Terminar revisión (${pending})` : reviewLabel(v, w),
      help: pending ? 'Manda tus comentarios, con tu decisión.' : 'Con un resumen y, si quieres, tu decisión.',
    });

  // Theirs already sent: on to the one that has waited the longest.
  const mine = v.detail?.data?.pr?.reviewers?.find((r) => !r.team && sameLogin(r.name, session.me))?.state;
  const following = mine === 'approved' || mine === 'changes' ? othersAsked(snap, v.item.id)[0] : undefined;
  if (following && !pending) own.push({ id: 'next-review', label: 'Siguiente review', help: following.title });

  // Whose review is asked: the card of its tab, where they're chosen.
  const pr = v.detail?.data?.pr;
  if (snap.reviews && pr?.state === 'OPEN' && !pr.isDraft && session.can(v.item.repo, 'acciones')) {
    const asked = pr.reviewers?.some((r) => r.state === 'waiting');
    own.push({
      id: 'reviewers',
      label: asked ? 'Cambiar revisores' : 'Pedir review',
      help: asked ? 'Pedírsela a otra persona, o dejar de esperar la de alguien.' : `Elegir quién revisa ${w.change.the}.`,
    });
  }

  // Where it only takes what's delegated, Delegar brings the issue in by
  // itself: importing it first is for one whose pull request is already open.
  const data = v.detail?.data;
  if (install?.takes === 'delegated' && data?.importable && !v.item.pr && data.actions?.some((a) => a.id === 'assign') && session.can(v.item.repo, 'acciones'))
    own.push({ id: 'import', label: 'Importar', help: 'Lo trae al tablero sin empezar nada.' });

  return own;
}

export function HeadButtons({
  v,
  next,
  rest,
  custom,
  menu,
  setMenu,
  pick,
}: {
  v: ItemPage;
  next: HeadAction | null;
  rest: HeadAction[];
  // A next step with a button of its own (Importar).
  custom?: ReactNode;
  menu: boolean;
  setMenu: (open: boolean) => void;
  pick: (action: HeadAction) => void;
}) {
  useShellVersion();

  return (
    <>
      {custom}
      {next && (
        <button
          className="btn-s primary"
          data-action={next.id}
          title={next.key ? `${next.help} (${next.key})` : next.help}
          // Held while a decision is on its way: one at a time.
          disabled={deciding(v.item.id)}
          onClick={(e) => {
            e.stopPropagation();
            pick(next);
          }}
        >
          {next.label}
          {next.key && (
            <>
              {' '}
              <kbd>{next.key}</kbd>
            </>
          )}
        </button>
      )}
      <ActionsMenu actions={rest} open={menu} setOpen={setMenu} pick={pick} />
    </>
  );
}

// Which page action a review's, the next one's or an import's button asks for.
export function usePageAction(open: { review: () => void; bringIn: () => void; nextReview: () => void; reviewers: () => void }) {
  return (id: string): boolean => {
    if (id === 'review' || id === 'start-review') open.review();
    else if (id === 'import') open.bringIn();
    else if (id === 'next-review') open.nextReview();
    else if (id === 'reviewers') open.reviewers();
    else return false;

    return true;
  };
}
