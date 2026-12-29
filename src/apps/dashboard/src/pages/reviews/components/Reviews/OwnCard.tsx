import { Suspense, useState } from 'react';
import { useCommonWords, useSession } from '@apps/dashboard/src/shell/hooks.js';
import { lazyNamed } from '@apps/dashboard/src/shell/lazy.js';
import { followUpOf, remindedNow } from '@apps/dashboard/src/pages/reviews/follow-up.js';
import type { OwnReview } from '@apps/dashboard/src/pages/reviews/model.js';
import { OwnRows } from './Rows.js';

const FollowUpDialog = lazyNamed(() => import('./FollowUpDialog.js'), 'FollowUpDialog');

// The person's own pull requests: first the ones ready to merge, which only they
// have left to merge, then whom each of the rest waits for, and following up
// on those.
export function OwnCard({ rows, now }: { rows: OwnReview[]; now: number }) {
  const session = useSession();
  const words = useCommonWords().change;
  const [open, setOpen] = useState(false);
  const reminded = remindedNow(now);
  const approved = rows.filter((r) => r.state === 'approved');
  const rest = rows.filter((r) => r.state !== 'approved');
  const steps = rows.flatMap((r) => {
    const step = session.can(r.repo, 'acciones') ? followUpOf(r, now) : null;

    return step && !(step.decision === 'remind' && reminded.includes(r.id)) ? [step] : [];
  });

  return (
    <div className="card">
      <h2>
        Tus {words.many}
        {rows.length > 0 && <span className="n">{rows.length}</span>}
        {steps.length > 0 && (
          <button className="btn-s primary" onClick={() => setOpen(true)}>
            Dar seguimiento
          </button>
        )}
      </h2>
      <div className="att">
        {approved.length > 0 && (
          <>
            <div className="ag ok">Listos para mergear</div>
            <OwnRows rows={approved} now={now} />
            {rest.length > 0 && <div className="ag">Los demás</div>}
          </>
        )}
        <OwnRows rows={rest} now={now} reminded={reminded} />
        {!rows.length && <div className="none">Ninguno abierto.</div>}
      </div>
      {open && (
        <Suspense fallback={null}>
          <FollowUpDialog steps={steps} now={now} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
