import { useShell, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { since } from '@ui/time.js';
import { askedText, OWN, type AskedReview, type OwnReview } from '@apps/dashboard/src/pages/reviews/model.js';

interface RowProps {
  r: AskedReview | OwnReview;
  dot: string;
  text: string;
  now: number;
}

function Row({ r, dot, text, now }: RowProps) {
  const shell = useShell();
  const words = useWords()(r.repo).change;
  // With several, two can have the same number.
  const several = useSnapshot().repos.length > 1;

  return (
    <button className="arow" onClick={() => shell.openItem(r.id)}>
      <Dot cls={dot} />
      <span className="t">{r.title}</span>
      <span className="w">{since(now - Date.parse(r.since))}</span>
      <span className="s">
        <GhIcon kind="pr" state="open" repo={r.repo} />
        {capital(words.one)} {words.ref(r.number)}
        {several ? ` en ${repoShort(r.repo)}` : ''} {text}
      </span>
    </button>
  );
}

// The reviews asked of the person.
export const AskedRows = ({ rows, now }: { rows: AskedReview[]; now: number }) =>
  rows.map((r) => <Row key={r.id} r={r} dot="warn" text={askedText(r)} now={now} />);

// Their own, with whom each waits for.
export const OwnRows = ({ rows, now }: { rows: OwnReview[]; now: number }) =>
  rows.map((r) => <Row key={r.id} r={r} dot={OWN[r.state].dot} text={`· ${OWN[r.state].text(r)}`} now={now} />);
