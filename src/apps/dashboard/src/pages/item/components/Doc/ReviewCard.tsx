import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { CheckName } from '@apps/dashboard/src/lib/CheckName.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { ago, useNow } from '@ui/time.js';
import { Chevron } from '@ui/components/Chevron.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Avatar, itemParam, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { CHECKED, checksOf, SAID, standingOf, type Icon, type Reviewer, type Tone } from './review-card.js';

// A pull request's review on its tab: where it stands with the step that
// comes next, and under it its checks and its reviewers, one mark each. Open,
// it names them all.

const PATHS: Record<Icon, string> = {
  changes: 'M6 3h9l4 4v14H6zM12.5 8v6M9.5 11h6M9.5 17.5h6',
  waiting: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3 2',
  done: 'M20 6 9 17l-5-5',
  failed: 'M6 6l12 12M18 6 6 18',
  commented: 'M4 5h16v11H10l-5 4v-4H4z',
  run: 'M8 5l10 7-10 7z',
};

const Mark = ({ icon, tone }: { icon: Icon; tone: Tone }) => (
  <svg className={`rv-mark ${tone}`} viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATHS[icon]} />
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
  const standing = standingOf(doc, checks, { me: session.me ?? '', approves: Boolean(d.actions?.some((a) => a.id === 'approve')) });

  return (
    <section className="rv-card" aria-label="Estado de la review">
      <div className="rv-top">
        <Mark icon={standing.icon} tone={standing.tone} />
        <b>{standing.text}</b>
        {standing.since && <Waited at={standing.since} now={now} />}
        {action && (
          <button className={`btn-s${headNext ? '' : ' primary'}`} title={action.help} disabled={again.sending} onClick={() => void again.send(asked)}>
            {again.sending ? 'Pidiendo…' : action.label}
          </button>
        )}
      </div>
      <button className="rv-sum" aria-expanded={open} aria-label="Ver los checks y los revisores" onClick={() => setOpen(!open)}>
        {checks.length > 0 && (
          <span className="rv-part">
            <span className="rv-line">
              <Mark {...CHECKED[told.worst]} />
              <span>{told.label}</span>
            </span>
            <Bar marks={told.bar} />
          </span>
        )}
        <Reviewers reviewers={reviewers} now={now} />
        <span className="rv-open" aria-hidden="true">
          <Chevron open={open} />
        </span>
      </button>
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
