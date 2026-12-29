import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { CheckName } from '@apps/dashboard/src/lib/CheckName.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Mark, type Tone } from '@apps/dashboard/src/lib/ReviewMark.js';
import { ago, useNow } from '@ui/time.js';
import { Chevron } from '@ui/components/Chevron.js';
import { useSession, useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { Avatar, itemParam, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { commitsSince, useCommits } from '@apps/dashboard/src/pages/item/files/commits.js';
import { ReviewerPicker } from './ReviewerPicker.js';
import { useReviewers } from './useReviewers.js';
import { CHECKED, checksOf, missingReview, NOT_ASKED, SAID, standingOf, type Reviewer } from './review-card.js';

// A pull request's review on its tab: where it stands with the step that
// comes next, and under it its checks and its reviewers, one mark each. Open,
// it names them all.

const Face = ({ r }: { r: Reviewer }) =>
  r.team ? (
    <span className="av rv-team" aria-hidden="true">
      {r.name[0]?.toUpperCase()}
    </span>
  ) : (
    <Avatar login={r.name} />
  );

// One mark each, under what it's about; a stretch is as long as what it stands for.
const Bar = ({ marks }: { marks: Array<{ tone: Tone; size: number }> }) => (
  <span className="rv-bar" aria-hidden="true">
    {marks.map(({ tone, size }, i) => (
      <i key={i} className={tone} style={{ flexGrow: size }} />
    ))}
  </span>
);

type Checks = NonNullable<ItemPage['item']['pr']>['checks'];

// How many faces fit on a phone.
const FACES = 4;

function Reviewers({ reviewers, now }: { reviewers: Reviewer[]; now: number }) {
  // Who asked for changes is named: the rest, by their face and their mark.
  const changes = reviewers.find((r) => r.state === 'changes');

  return (
    <span className="rv-part rv-people">
      <span className="rv-line">
        {reviewers.slice(0, FACES).map((r) => (
          <span
            key={`${r.team ? 'team:' : ''}${r.name}`}
            className="rv-who"
            title={`${r.name}: ${SAID[r.state].text}${r.since ? ` ${ago(r.since, now)}` : ''}`}
          >
            <span className="rv-face">
              <Face r={r} />
              <Mark {...SAID[r.state]} />
            </span>
            {r === changes && <span className="rv-said">{r.name} solicitó cambios</span>}
          </span>
        ))}
        {reviewers.length > FACES && <span className="m">+{reviewers.length - FACES}</span>}
        {!reviewers.length && <span className="m">Sin revisores</span>}
      </span>
      {reviewers.length > 0 && <Bar marks={reviewers.map((r) => ({ tone: SAID[r.state].tone, size: 1 }))} />}
    </span>
  );
}

const CheckRow = ({ check }: { check: Checks[number] }) => (
  <li>
    <span className="av rv-check" aria-hidden="true">
      <Mark icon="run" tone="idle" />
    </span>
    <CheckName check={check} />
    <span className="m">
      {CHECKED[check.outcome].text}
      <Mark {...CHECKED[check.outcome]} />
    </span>
  </li>
);

// Asked again, all of them at once.
function useAskAgain(v: ItemPage) {
  const shell = useShell();
  const [sending, setSending] = useState(false);
  // `fresh`: the commits since they asked for changes.
  const send = async (names: string[], fresh: number) => {
    const shown = clickTimer('decision');
    setSending(true);
    try {
      await ok(client.api.items[':id'].decision.$post({ param: itemParam(v.item.id), json: { decision: 'ask-again' } }));
      shell.toast(`Se volvió a pedir la review a ${names.join(', ')}${fresh ? `, con ${fresh} ${fresh === 1 ? 'commit nuevo' : 'commits nuevos'}` : ''}.`);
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

const Waited = ({ at, now }: { at: string; now: number }) => (
  <time className="m" dateTime={at} title={`Pedida el ${when(at)}`}>
    {ago(at, now)}
  </time>
);

export function ReviewCard({ v, headNext }: { v: ItemPage; headNext: boolean }) {
  const session = useSession();
  const now = useNow();
  const [open, setOpen] = useState(false);
  const [passed, setPassed] = useState(false);
  const snap = useSnapshot();
  const again = useAskAgain(v);
  const d = v.detail!.data!;
  // A review just sent is on the list's before the page is read again (shell/state/review.ts).
  const listed = v.item.pr?.number === d.pr!.number ? v.item.pr : undefined;
  const doc = { ...d.pr!, reviewDecision: listed?.reviewDecision || d.pr!.reviewDecision };
  // The list's are read more often, but it doesn't have a pull request just opened, nor each part's.
  const checks = listed?.checks ?? doc.checks ?? [];
  const reviewers = doc.reviewers ?? [];
  const told = checksOf(checks);
  // Whoever asks doesn't ask themself.
  const asked = reviewers.filter((r) => r.state === 'changes' && r.name.toLowerCase() !== session.me?.toLowerCase()).map((r) => r.name);
  const action = d.actions?.find((a) => a.id === 'ask-again');
  // Since the oldest of their reviews: what they all have to look at.
  const commits = useCommits(v.item.id, Boolean(action)).data;
  const fresh = Math.max(0, ...reviewers.filter((r) => r.state === 'changes').map((r) => commitsSince(commits, r.sha)));
  const viewer = {
    me: session.me ?? '',
    approves: Boolean(d.actions?.some((a) => a.id === 'approve')),
    team: Boolean(snap.reviews?.asked.some((r) => r.id === v.item.id && r.team)),
  };
  const standing = standingOf(doc, checks, viewer, listed?.held);

  // Theirs, without anybody asked: whom to ask, right here.
  const missing = missingReview(doc, standing, session.me ?? '');
  const picking = useReviewers(v, { missing });
  const checksPart = checks.length > 0 && (
    <span className="rv-part">
      <span className="rv-line">
        <Mark {...CHECKED[told.worst]} />
        <span>{told.label}</span>
      </span>
      <Bar marks={told.bar} />
    </span>
  );

  return (
    <section className="rv-card" aria-label="Estado de la review">
      <div className="rv-top">
        <Mark {...(picking.on && missing ? NOT_ASKED : { icon: standing.icon, tone: standing.tone })} />
        <b>{picking.on ? picking.title : standing.text}</b>
        {!picking.on && standing.since && <Waited at={standing.since} now={now} />}
        {picking.on && (
          <button className={`btn-s${headNext ? '' : ' primary'}`} disabled={!picking.ready || picking.sending} onClick={() => void picking.send()}>
            {picking.sending ? (picking.changing ? 'Guardando…' : 'Pidiendo…') : picking.label}
          </button>
        )}
        {picking.on && picking.changing && (
          <button className="btn-s" disabled={picking.sending} onClick={picking.cancel}>
            Cancelar
          </button>
        )}
        {!picking.on && picking.undoable && (
          <button className="btn-s" disabled={picking.sending} onClick={() => void picking.takeBack()}>
            Deshacer
          </button>
        )}
        {!picking.on && action && (
          <button className={`btn-s${headNext ? '' : ' primary'}`} title={action.help} disabled={again.sending} onClick={() => void again.send(asked, fresh)}>
            {again.sending ? 'Pidiendo…' : action.label}
          </button>
        )}
      </div>
      {picking.on ? (
        <div className="rv-sum rv-pick">
          {checksPart && (
            <button type="button" className="rv-checks" aria-expanded={open} aria-label={`Ver los checks: ${told.label}`} onClick={() => setOpen(!open)}>
              {checksPart}
              <Chevron open={open} />
            </button>
          )}
          <ReviewerPicker item={v.item.id} names={picking.names} chosen={picking.chosen} busy={picking.sending} onToggle={picking.toggle} />
        </div>
      ) : (
        <button className="rv-sum" aria-expanded={open} aria-label="Ver los checks y los revisores" onClick={() => setOpen(!open)}>
          {checksPart}
          <Reviewers reviewers={reviewers} now={now} />
          <span className="rv-open" aria-hidden="true">
            <Chevron open={open} />
          </span>
        </button>
      )}
      {open && (
        <ul className="checks rv-list">
          {reviewers.map((r) => (
            <li key={`${r.team ? 'team:' : ''}${r.name}`}>
              <Face r={r} />
              <span>{r.name}</span>
              <span className="m">
                {SAID[r.state].text}
                {r.since && <Waited at={r.since} now={now} />}
                <Mark {...SAID[r.state]} />
              </span>
            </li>
          ))}
          {told.listed.map((check, i) => (
            <CheckRow key={`check:${i}`} check={check} />
          ))}
          {told.folded.length > 0 && (
            <li>
              <button type="button" className="rv-fold" aria-expanded={passed} onClick={() => setPassed(!passed)}>
                <Chevron open={passed} />
                {told.folded.length} checks pasaron
              </button>
              <span className="m">
                <Mark {...CHECKED.passed} />
              </span>
            </li>
          )}
          {passed && told.folded.map((check, i) => <CheckRow key={`passed:${i}`} check={check} />)}
        </ul>
      )}
    </section>
  );
}
