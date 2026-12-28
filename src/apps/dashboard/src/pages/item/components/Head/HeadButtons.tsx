import type { ReactNode } from 'react';
import { useShellVersion, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { deciding } from '@apps/dashboard/src/pages/item/Decide.js';
import type { ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { reviewLabel } from '@apps/dashboard/src/pages/item/Review.js';
import { ActionsMenu } from '../Actions/ActionsMenu.js';
import type { HeadAction } from './next.js';

// The head's buttons: the next step, filled and first, and Acciones with the
// rest. What each one does is the page's (Item.tsx).

// The actions the list doesn't have, since they aren't asked of the server:
// finishing a review.
export function useOwnActions(v: ItemPage | null): HeadAction[] {
  const w = useWords()(v?.item.repo ?? '');
  if (!v) return [];
  const own: HeadAction[] = [];
  const pending = v.files.pending.length;

  if (v.draftReview || (pending > 0 && v.heads.length > 0))
    own.push({
      id: pending ? 'review' : 'start-review',
      label: pending ? `Terminar revisión (${pending})` : reviewLabel(v, w),
      help: pending ? 'Manda tus comentarios, con tu decisión.' : 'Con un resumen y, si quieres, tu decisión.',
    });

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

// Which page action a review's button asks for.
export function usePageAction(open: { review: () => void }) {
  return (id: string): boolean => {
    if (id === 'review' || id === 'start-review') open.review();
    else return false;

    return true;
  };
}
