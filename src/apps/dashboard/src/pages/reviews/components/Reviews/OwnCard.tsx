import { Suspense, useState } from 'react';
import { useCommonWords, useSession } from '@apps/dashboard/src/shell/hooks.js';
import { lazyNamed } from '@apps/dashboard/src/shell/lazy.js';
import { followUpOf, remindedNow } from '@apps/dashboard/src/pages/reviews/follow-up.js';
import type { OwnReview } from '@apps/dashboard/src/pages/reviews/model.js';
import { OwnRows } from './Rows.js';

const FollowUpDialog = lazyNamed(() => import('./FollowUpDialog.js'), 'FollowUpDialog');

// The person's own pull requests, whom each waits for, and following up on
// the ones that wait for someone.
export function OwnCard({ rows, now }: { rows: OwnReview[]; now: number }) {
  const session = useSession();
  const words = useCommonWords().change;
  const [open, setOpen] = useState(false);
  const reminded = remindedNow(now);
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
      <div className="att">{rows.length ? <OwnRows rows={rows} now={now} reminded={reminded} /> : <div className="none">Ninguno abierto.</div>}</div>
      {open && (
        <Suspense fallback={null}>
          <FollowUpDialog steps={steps} now={now} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
