import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { CheckName } from '@apps/dashboard/src/lib/CheckName.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Avatar, checksChip, itemParam, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { CHECK_STATE } from '../Item/model.js';
import { SAID, standingOf, type Reviewer, type Tone } from './review-card.js';

// A pull request's review on its tab: where it stands with the step that
// comes next, and under it its checks and its reviewers, one mark each. Open,
// it names them all.

const PATHS: Record<Tone, string> = {
  ok: 'M20 6 9 17l-5-5',
  warn: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3 2',
  crit: 'M14 3H5v18h14V8ZM12 9v5M9.5 11.5h5M9.5 17h5',
  idle: 'M4 5h16v11H9l-5 4Z',
};

const Mark = ({ tone }: { tone: Tone }) => (
  <svg className={`rv-mark ${tone}`} viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATHS[tone]} />
  </svg>
);

const Face = ({ r }: { r: Reviewer }) =>
  r.team ? (
    <span className="av rv-team" aria-hidden="true">
      {r.name[0]?.toUpperCase()}
    </span>
  ) : (
    <Avatar login={r.name} />
  );

// One mark each, under what it's about.
const Bar = ({ tones }: { tones: string[] }) => (
  <span className="rv-bar" aria-hidden="true">
    {tones.map((tone, i) => (
      <i key={i} className={tone} />
    ))}
  </span>
);

// How many faces fit on a phone.
const FACES = 4;

function Reviewers({ reviewers }: { reviewers: Reviewer[] }) {
  // Who asked for changes is named: the rest, by their face and their mark.
  const changes = reviewers.find((r) => r.state === 'changes');

  return (
    <span className="rv-part rv-people">
      <span className="rv-line">
        {reviewers.slice(0, FACES).map((r) => (
          <span key={`${r.team ? 'team:' : ''}${r.name}`} className="rv-who" title={`${r.name}: ${SAID[r.state].text}`}>
            <span className="rv-face">
              <Face r={r} />
              <Mark tone={SAID[r.state].tone} />
            </span>
            {r === changes && <span className="rv-said">{r.name} solicitó cambios</span>}
          </span>
        ))}
        {reviewers.length > FACES && <span className="m">+{reviewers.length - FACES}</span>}
        {!reviewers.length && <span className="m">Sin revisores</span>}
      </span>
      {reviewers.length > 0 && <Bar tones={reviewers.map((r) => SAID[r.state].tone)} />}
    </span>
  );
}

// Asked again, all of them at once.
function useAskAgain(v: ItemPage) {
  const shell = useShell();
  const [sending, setSending] = useState(false);
  const send = async (names: string[]) => {
    const shown = clickTimer('decision');
    setSending(true);
    try {
      await ok(client.api.items[':id'].decision.$post({ param: itemParam(v.item.id), json: { decision: 'ask-again' } }));
      shell.toast(`Se volvió a pedir la review a ${names.join(', ')}.`);
      const read = v.files.reread();
      shown(read);
      await read;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      shell.toast(`No se pidió la review: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };

  return { sending, send };
}

export function ReviewCard({ v, headNext }: { v: ItemPage; headNext: boolean }) {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const again = useAskAgain(v);
  const d = v.detail!.data!;
  // A review just sent is on the list's before the page is read again (shell/state/review.ts).
  const listed = v.item.pr?.number === d.pr!.number ? v.item.pr : undefined;
  const doc = { ...d.pr!, reviewDecision: listed?.reviewDecision || d.pr!.reviewDecision };
  // The list has the checks of its PR, not those of another part.
  const checks = listed?.checks ?? [];
  const reviewers = doc.reviewers ?? [];
  const chip = checksChip(checks);
  // Whoever asks doesn't ask themself.
  const asked = reviewers.filter((r) => r.state === 'changes' && r.name.toLowerCase() !== session.me?.toLowerCase()).map((r) => r.name);
  const action = d.actions?.find((a) => a.id === 'ask-again');
  const standing = standingOf(doc, checks, { me: session.me ?? '', approves: Boolean(d.actions?.some((a) => a.id === 'approve')) });

  return (
    <section className="rv-card" aria-label="Estado de la review">
      <div className="rv-top">
        <Mark tone={standing.tone} />
        <b>{standing.text}</b>
        {action && (
          <button className={`btn-s${headNext ? '' : ' primary'}`} title={action.help} disabled={again.sending} onClick={() => void again.send(asked)}>
            {again.sending ? 'Pidiendo…' : action.label}
          </button>
        )}
      </div>
      <button className="rv-sum" aria-expanded={open} aria-label="Ver los checks y los revisores" onClick={() => setOpen(!open)}>
        {chip && (
          <span className="rv-part">
            <span className="rv-line">
              <Dot cls={chip[0]} />
              <span>{chip[1][0]!.toUpperCase() + chip[1].slice(1)}</span>
            </span>
            <Bar tones={checks.map((c) => CHECK_STATE[c.outcome]![0])} />
          </span>
        )}
        <Reviewers reviewers={reviewers} />
        <span className="rv-open" aria-hidden="true">
          {open ? '▴' : '▾'}
        </span>
      </button>
      {open && (
        <ul className="checks rv-list">
          {reviewers.map((r) => (
            <li key={`${r.team ? 'team:' : ''}${r.name}`}>
              <Face r={r} />
              <span>{r.name}</span>
              <span className="m">
                <Mark tone={SAID[r.state].tone} />
                {SAID[r.state].text}
              </span>
            </li>
          ))}
          {checks.map((check, i) => (
            <li key={`check:${i}`}>
              <Dot cls={CHECK_STATE[check.outcome]![0]} />
              <CheckName check={check} />
              <span className="m">{CHECK_STATE[check.outcome]![1]}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
