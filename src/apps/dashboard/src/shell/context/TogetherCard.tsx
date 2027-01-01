import { useState } from 'react';
import { answerCard, type CardAnswer, type ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { Chevron } from '@ui/components/Chevron.js';
import { ActionIcon } from '@ui/components/conversation/ActionIcon.js';
import { Card } from '@ui/components/conversation/Card.js';
import { Glyph } from '@ui/components/Glyph.js';
import { useShell, useWords } from '../hooks.js';
import { itemPath } from '../state/paths.js';
import { commonText, doingWord, foldOf, rowsOf, summaryOf, titleOf, whyOf, type Row } from './together-says.js';

// An action asked for on several items in one message (#1673): one card, with
// how many, what couldn't be done in sight with why, and the rest folded.
// Other people's pull requests (#1667) wait here for one confirmation: each is
// its own on the server, so one that got new commits stays out.

// What goes out in the person's name is read without a click up to these many.
const OPEN_UP_TO = 3;

const Said = ({ text, repo }: { text: { label: string; value: string }; repo: string }) => (
  <div className="cv-said">
    {text.label && <b>{text.label}</b>}
    <Md text={text.value} repo={repo} mentions />
  </div>
);

const MARK = {
  done: <Glyph name="check" label="Hecho" />,
  failed: <Glyph name="close" label="Sin hacer" />,
  cancelled: null,
  pending: null,
  running: null,
};

export function TogetherCard({ cards, item, me, repo }: { cards: ChatActionView[]; item: string | null; me: string; repo: string }) {
  // The ones just confirmed or tried again, and how many are answered already.
  const [going, setGoing] = useState<{ ids: Set<string>; done: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const shell = useShell();
  const wordsOf = useWords();
  const words = wordsOf(repo);

  const rows = rowsOf(cards, going?.ids);
  const now = rows.flatMap((row) => row.cards);
  const pending = now.filter((card) => card.status === 'pending');
  const waiting = pending.filter((card) => card.canConfirm);
  const again = now.filter((card) => card.status === 'failed' && card.askedBy === me);
  const asks = pending.length > 0 && !going;

  // What's in sight: all of them while they wait, and then what couldn't be done.
  const inSight = asks ? rows : rows.filter((row) => row.state === 'failed');
  const rest = asks ? [] : rows.filter((row) => row.state !== 'failed');
  const common = commonText(rows);
  const says = !common && rest.some((row) => row.cards.some((card) => card.text || card.warnings?.length));
  const open = chosen ?? (says && rows.length <= OPEN_UP_TO);
  const repos = new Set(rows.map((row) => repoOf(row.target)).filter(Boolean));

  // One after the other: each says how it ended in its row.
  const answer = async (what: CardAnswer, which: ChatActionView[]) => {
    setBusy(true);
    setError(null);
    const ids = new Set(which.map((card) => card.id));
    if (what !== 'cancel') setGoing({ ids: new Set(ids), done: 0 });
    try {
      for (const card of which) {
        await answerCard(item, card.id, what);
        ids.delete(card.id);
        if (what !== 'cancel') setGoing({ ids: new Set(ids), done: which.length - ids.size });
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGoing(null);
      setBusy(false);
    }
  };

  const list = (shown: Row[]) =>
    shown.length > 0 && (
      <ul className={`cv-many${asks ? ' ask' : ''}`}>
        {shown.map((row) => (
          <li key={row.target} data-status={row.state}>
            {!asks && <span className={`st${row.state === 'done' ? ' ok' : row.state === 'failed' ? ' crit' : ''}`}>{MARK[row.state]}</span>}
            {row.target ? (
              <a
                className="cv-item"
                href={itemPath(row.target)}
                title={row.title}
                onClick={(e) => {
                  e.preventDefault();
                  shell.openItem(row.target);
                }}
              >
                {row.title}
              </a>
            ) : (
              <b className="cv-item">{row.title}</b>
            )}
            <span className="num">{refOf(row, repos.size > 1, asks)}</span>
            {row.state === 'failed' && <span className="bad">{whyOf(row, cards, words)}</span>}
            {!common && row.cards.map((card) => card.text && <Said key={card.id} text={card.text} repo={repoOf(row.target) || repo} />)}
            {row.cards
              .flatMap((card) => card.warnings ?? [])
              .map((warning) => (
                <p key={warning} className="cv-warn">
                  {warning}
                </p>
              ))}
          </li>
        ))}
      </ul>
    );

  const running = rows.some((row) => row.state === 'running');
  const foot = running ? (
    <span className="tot" role="status">
      <Dot cls="live" />
      {doingWord(cards)}{' '}
      {going ? `${going.done} de ${going.done + going.ids.size}` : `${rows.filter((row) => row.state !== 'running').length} de ${rows.length}`}
    </span>
  ) : waiting.length ? (
    <>
      <button type="button" className="btn-s primary" disabled={busy} onClick={() => void answer('confirm', waiting)}>
        {cards[0]!.button}
      </button>
      <button type="button" className="btn-s" disabled={busy} onClick={() => void answer('cancel', waiting)}>
        Cancelar
      </button>
    </>
  ) : pending.length ? (
    <span className="tot">Espera que {cards[0]!.askedBy} los confirme</span>
  ) : (
    <>
      <span className="tot">{summaryOf(rows, cards, words)}</span>
      {again.length > 0 && (
        <button type="button" className="btn-s" disabled={busy} onClick={() => void answer('retry', again)}>
          Volver a intentar
        </button>
      )}
    </>
  );

  return (
    <Card
      icon={<ActionIcon actions={cards.map((card) => card.action)} />}
      title={titleOf(cards, rows.length, words)}
      className={running || pending.length ? undefined : 'done'}
      data-card={cards[0]!.id}
      actions={foot}
    >
      {common && <Said text={common} repo={repo} />}
      {list(inSight)}
      {rest.length > 0 && (
        <button type="button" className="cv-fold" aria-expanded={open} onClick={() => setChosen(!open)}>
          {open ? 'Ocultar' : 'Ver'} {foldOf(rest, rows.length, cards, words)}
          <Chevron open={open} />
        </button>
      )}
      {open && list(rest)}
      {asks && <p className="cv-hint">Va con el commit de cada uno: si a alguno le llega otro antes de confirmar, ese no se hace.</p>}
      {error && (
        <p className="tot crit" role="alert">
          {error}
        </p>
      )}
    </Card>
  );

  // «shoppingcart #208» when they're of several repos; while it waits, also whose it is and its commit.
  function refOf(row: Row, several: boolean, whole: boolean) {
    const theirs = row.cards[0]!.theirs;
    const where = repoOf(row.target);
    const number = /#(\d+)$/.exec(row.target)?.[1];
    const ref = theirs?.ref ?? (number ? wordsOf(where || repo).change.ref(Number(number)) : row.target.split('/').at(-1));

    return (
      <>
        {several && where ? `${where.split('/').at(-1)} ` : ''}
        {ref}
        {whole && theirs && ` · de ${theirs.author}`}
        {whole && theirs?.commit && (
          <>
            {' · '}
            <span className="mono">{theirs.commit}</span>
          </>
        )}
      </>
    );
  }
}

const repoOf = (target: string) => /^(.+)#\d+$/.exec(target)?.[1] ?? '';
