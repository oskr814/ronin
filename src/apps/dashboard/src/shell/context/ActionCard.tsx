import { useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { answerCard, type CardAnswer, type ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { ActionIcon } from '@ui/components/conversation/ActionIcon.js';
import { Card } from '@ui/components/conversation/Card.js';
import { changeVars } from '@apps/dashboard/src/lib/preview-vars.js';
import { S } from '../state.js';
import { useShell } from '../hooks.js';
import { draftOf, NamedVars, type NamedValues } from '../vars/NamedVars.js';
import { ToolLink } from '../vars/ToolLink.js';
import { itemPath } from '../state/paths.js';
import { FindingRows } from './FindingRows.js';

// What ronin did from the page in the chat (#1081): done at once (#1334), a
// card with what was done, whole what went out in the person's name, and how
// it ended, with Volver a intentar when it failed. Only new issues, read
// whole before they're made, and the variables of a preview (#1162) wait on
// it, for who asked for them to confirm or write them; and a tool of the
// workspace (#1670), for an administrator to write its credential.

// What a tool's card calls its user.
const USER = 'Usuario';

const ENDED = new Set(['done', 'cancelled', 'replaced', 'stale', 'failed']);

export function ActionCard({ card, item, me, repo }: { card: ChatActionView; item: string | null; me: string; repo: string }) {
  const [busy, setBusy] = useState<CardAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The variables it asks for (#1162): they go to the preview, not with the card.
  const [values, setValues] = useState<NamedValues>({});
  const admin = Boolean(S.snap?.access.admin);
  const can = card.status === 'pending' && (card.asks ? admin : card.canConfirm);
  const asking = can ? card.fields : undefined;
  const connecting = can && card.asks ? [...(card.asks.user ? [USER] : []), card.asks.credential] : undefined;
  const unwritten = asking ? !asking.some((name) => values[name]) : Boolean(connecting?.some((name) => !values[name]?.trim()));
  const mine = card.askedBy === me;
  const shell = useShell();

  const answer = async (what: CardAnswer) => {
    setBusy(what);
    setError(null);
    try {
      const on = card.on ?? item;
      if (asking && what === 'confirm' && on) {
        await changeVars(on, draftOf(asking, values));
        setValues({});
      }
      const typed =
        connecting && what === 'confirm' ? { credential: values[card.asks!.credential]!, ...(card.asks!.user ? { user: values[USER]! } : {}) } : undefined;
      const refused = await answerCard(item, card.id, what, typed);
      if (!refused) setValues({});
      setError(refused);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const foot = () => {
    if (can)
      return (
        <>
          <button type="button" className="btn-s primary" disabled={busy !== null || unwritten} onClick={() => void answer('confirm')}>
            {busy === 'confirm' ? (connecting ? 'Probando la conexión…' : `${card.button}…`) : card.button}
          </button>
          {/* Two ways to go on (#1467): neither is undone, so there's nothing to cancel. */}
          <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void answer(card.other ? 'other' : 'cancel')}>
            {card.other ? (busy === 'other' ? `${card.other}…` : card.other) : 'Cancelar'}
          </button>
        </>
      );
    if (card.status === 'pending') return <span className="tot">Espera que {card.asks ? 'un administrador' : card.askedBy} la confirme</span>;
    // An answer waiting for the changes to be sent (#1080): it goes then, with no click; who asked it can still stop it.
    if (card.status === 'held')
      return (
        <>
          <span className="tot">{card.outcome}</span>
          {mine && (
            <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void answer('cancel')}>
              Cancelar
            </button>
          )}
        </>
      );

    return (
      <>
        <span className={`tot${card.status === 'failed' || card.status === 'stale' ? ' crit' : ''}`}>
          {card.outcome ?? (card.status === 'running' ? 'En curso…' : '')}
          {card.url && card.status === 'done' && (
            <>
              {' '}
              <a href={card.url} target="_blank" rel="noreferrer">
                Ver
              </a>
            </>
          )}
        </span>
        {card.tool && admin && <ToolLink tool={card.tool} />}
        {/* Their brief adjusted (#961): all of it is there. */}
        {card.action === 'brief-adjust' && card.status === 'done' && (
          <a
            className="cv-next"
            href="/seguimiento"
            onClick={(e) => {
              e.preventDefault();
              shell.openFollowing();
            }}
          >
            Ver Seguimiento
          </a>
        )}
        {card.action === 'task-change' && card.status === 'done' && (
          <a
            className="cv-next"
            href={`/seguimiento${card.task ? `/${card.task}` : ''}`}
            onClick={(e) => {
              e.preventDefault();
              shell.openFollowing(card.task);
            }}
          >
            {card.task ? 'Ver la tarea' : 'Ver Seguimiento'}
          </a>
        )}
        {/* What it made, to go on there (#1083); also what a card that failed made before failing (#959). */}
        {(card.status === 'done' || card.status === 'failed') &&
          card.links?.map((link) => (
            <a
              key={link.id}
              className="cv-next"
              href={itemPath(link.id)}
              onClick={(e) => {
                e.preventDefault();
                shell.openItem(link.id);
              }}
            >
              {link.label}
            </a>
          ))}
        {card.status === 'failed' && mine && (
          <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void answer('retry')}>
            Volver a intentar
          </button>
        )}
      </>
    );
  };

  return (
    <Card
      icon={<ActionIcon actions={[card.action]} />}
      title={card.title}
      className={ENDED.has(card.status) ? 'done' : undefined}
      data-card={card.id}
      data-status={card.status}
      actions={foot()}
    >
      {/* The issue it's done on, when it isn't the conversation's: named in the workspace's chat. */}
      {card.item && (
        <a
          className="cv-item"
          href={itemPath(card.item.id)}
          onClick={(e) => {
            e.preventDefault();
            shell.openItem(card.item!.id);
          }}
        >
          {card.item.title}
        </a>
      )}
      {card.text && (
        <div className="cv-said">
          {card.text.label && <b>{card.text.label}</b>}
          <Md text={card.text.value} repo={repo} mentions />
        </div>
      )}
      {card.findings && <FindingRows findings={card.findings} item={card.on ?? item} />}
      {asking || connecting ? (
        <NamedVars names={asking ?? connecting!} shown={connecting && USER} values={values} onChange={setValues} disabled={busy !== null} />
      ) : (
        card.fields && <p className="mono cv-fields">{card.fields.join(', ')}</p>
      )}
      {card.status === 'pending' && card.notes.length > 0 && (
        <ul className="cv-notes">
          {card.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {card.warnings?.map((warning) => (
        <p key={warning} className="cv-warn">
          {warning}
        </p>
      ))}
      {error && (
        <p className="tot crit" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}
