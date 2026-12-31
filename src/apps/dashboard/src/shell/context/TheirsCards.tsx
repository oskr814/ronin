import { useState } from 'react';
import { answerCard, type CardAnswer, type ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { Card } from '@ui/components/conversation/Card.js';
import { useShell, useWords } from '../hooks.js';
import { itemPath } from '../state/paths.js';

// Several pull requests of other people asked for in one message (#1667): one
// card with the list and one confirmation. On the server each is its own, with
// its commit, so one that got new commits stays out and the rest is done.

export function TheirsCards({ cards, item, me, repo }: { cards: ChatActionView[]; item: string | null; me: string; repo: string }) {
  const [busy, setBusy] = useState<CardAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shell = useShell();
  const { change } = useWords()(repo);

  const { button, action, askedBy } = cards[0]!;
  // Tried again, the last one is what counts.
  const shown = cards.filter((card, i) => !cards.slice(i + 1).some((later) => later.on === card.on && later.title === card.title));
  const pending = shown.filter((card) => card.status === 'pending');
  const waiting = pending.filter((card) => card.canConfirm);
  const failed = askedBy === me ? shown.filter((card) => card.status === 'failed') : [];

  // One after the other: each says how it ended in its row.
  const answer = async (what: CardAnswer, which: ChatActionView[]) => {
    setBusy(what);
    setError(null);
    try {
      for (const card of which) await answerCard(item, card.id, what);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const foot = waiting.length ? (
    <>
      <button type="button" className="btn-s primary" disabled={busy !== null} onClick={() => void answer('confirm', waiting)}>
        {busy === 'confirm' ? `${button}…` : button}
      </button>
      <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void answer('cancel', waiting)}>
        Cancelar
      </button>
    </>
  ) : pending.length ? (
    <span className="tot">Espera que {askedBy} los confirme</span>
  ) : failed.length ? (
    <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void answer('retry', failed)}>
      Volver a intentar
    </button>
  ) : null;

  return (
    <Card
      title={`${button}${action === 'merge' ? '' : ' de'} ${shown.length} ${change.many} de otras personas`}
      className={pending.length ? undefined : 'done'}
      data-card={cards[0]!.id}
      actions={foot}
    >
      <ul className="cv-theirs">
        {shown.map((card) => {
          const id = card.on ?? card.item?.id;

          return (
            <li key={card.id} data-status={card.status}>
              {id ? (
                <a
                  className="cv-item"
                  href={itemPath(id)}
                  onClick={(e) => {
                    e.preventDefault();
                    shell.openItem(id);
                  }}
                >
                  {card.item?.title ?? card.title}
                </a>
              ) : (
                <b className="cv-item">{card.title}</b>
              )}
              <span className="of">
                {card.theirs!.ref} · de {card.theirs!.author}
                {card.theirs!.commit && (
                  <>
                    {' · '}
                    <span className="mono">{card.theirs!.commit}</span>
                  </>
                )}
              </span>
              {card.status !== 'pending' && (
                <span className={`how${card.status === 'failed' || card.status === 'stale' ? ' crit' : ''}`}>{card.outcome ?? 'En curso…'}</span>
              )}
            </li>
          );
        })}
      </ul>
      {pending.length > 0 && <p className="cv-hint">Va con el commit de cada uno: si a alguno le llega otro antes de confirmar, ese no se hace.</p>}
      {error && (
        <p className="tot crit" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}
