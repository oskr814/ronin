import { useShell, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { Mark, type Icon, type Tone } from '@apps/dashboard/src/lib/ReviewMark.js';
import { since } from '@ui/time.js';
import { askedText, names, OWN, type AskedReview, type OwnReview } from '@apps/dashboard/src/pages/reviews/model.js';
import { openAsked } from '@apps/dashboard/src/pages/reviews/turn.js';

interface RowProps {
  r: AskedReview | OwnReview;
  icon: Icon;
  tone: Tone;
  text: string;
  now: number;
  // It stands out among the others.
  ready?: boolean;
  open?: () => void;
}

function Row({ r, icon, tone, text, now, ready, open }: RowProps) {
  const shell = useShell();
  const words = useWords()(r.repo).change;
  // With several, two can have the same number.
  const several = useSnapshot().repos.length > 1;

  return (
    <button className={`arow${ready ? ' ready' : ''}`} onClick={open ?? (() => shell.openItem(r.id))}>
      <Mark icon={icon} tone={tone} />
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
export function AskedRows({ rows, now }: { rows: AskedReview[]; now: number }) {
  const shell = useShell();

  return rows.map((r) => <Row key={r.id} r={r} icon="waiting" tone="warn" text={askedText(r)} now={now} open={() => openAsked(shell, r)} />);
}

// Their own, with whom each waits for. `reminded`: the ones a reminder was just sent for.
export const OwnRows = ({ rows, now, reminded = [] }: { rows: OwnReview[]; now: number; reminded?: string[] }) =>
  rows.map((r) => {
    const { icon, tone, text } = OWN[r.state];
    const said = r.state === 'waiting' && reminded.includes(r.id) ? `recordatorio enviado a ${names(r.who)}` : text(r);

    return <Row key={r.id} r={r} icon={icon} tone={tone} text={`· ${said}`} now={now} ready={r.state === 'approved'} />;
  });
