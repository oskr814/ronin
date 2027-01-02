import { useState } from 'react';
import { decideIssues, type ProposedIssueView } from '@apps/dashboard/src/lib/brief.js';
import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { Chevron } from '@ui/components/Chevron.js';
import { Glyph } from '@ui/components/Glyph.js';
import { ActionIcon } from '@ui/components/conversation/ActionIcon.js';
import { Card } from '@ui/components/conversation/Card.js';
import { useShell } from '../hooks.js';
import { itemPath } from '../state/paths.js';

// The issues a brief proposes (#961): each one can be read whole, and those
// marked are created; the rest is discarded. Decided by anyone of the
// workspace, for everyone: the card says how each one is now.

const issues = (n: number) => `${n} ${n === 1 ? 'issue' : 'issues'}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// «2 issues creados por luis-dev», «1 issue creado, 1 descartado».
export function titleOf(all: ProposedIssueView[], me: string): string {
  const open = all.filter((p) => p.status === 'open' || p.status === 'creating').length;
  if (open) return `${issues(open)} propuesto${open === 1 ? '' : 's'}`;

  const created = all.filter((p) => p.status === 'created').length;
  const discarded = all.length - created;
  const says = [
    ...(created ? [`${issues(created)} creado${created === 1 ? '' : 's'}`] : []),
    ...(discarded ? [created ? plural(discarded, 'descartado') : `${issues(discarded)} descartado${discarded === 1 ? '' : 's'}`] : []),
  ].join(', ');
  const by = new Set(all.map((p) => p.by));
  const other = by.size === 1 ? [...by][0] : undefined;

  return other && other !== me ? `${says} por ${other}` : says;
}

export function ProposedIssues({ card, me }: { card: ChatActionView; me: string }) {
  const all = card.proposals ?? [];
  const [off, setOff] = useState<string[]>([]);
  const [busy, setBusy] = useState<'create' | 'discard' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = all.filter((p) => p.canDecide);
  const picked = open.filter((p) => !off.includes(p.id));

  if (!all.length) return null;

  const decide = async (what: 'create' | 'discard') => {
    const create = what === 'create' ? picked.map((p) => p.id) : [];
    setBusy(what);
    setError(null);
    try {
      setError(
        await decideIssues(
          create,
          open.map((p) => p.id).filter((id) => !create.includes(id)),
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      icon={<ActionIcon actions={[card.action]} />}
      title={titleOf(all, me)}
      className={open.length ? undefined : 'done'}
      data-card={card.id}
      actions={
        open.length > 0 && (
          <>
            <button type="button" className="btn-s primary" disabled={busy !== null || !picked.length} onClick={() => void decide('create')}>
              {busy === 'create' ? 'Creando…' : `Crear ${issues(picked.length)}`}
            </button>
            <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void decide('discard')}>
              {busy === 'discard' ? 'Descartando…' : 'Descartar'}
            </button>
          </>
        )
      }
    >
      <ul className="bf-props">
        {all.map((p) => (
          <Proposed
            key={p.id}
            p={p}
            picked={!off.includes(p.id)}
            disabled={busy !== null}
            onPick={() => setOff((had) => (had.includes(p.id) ? had.filter((id) => id !== p.id) : [...had, p.id]))}
          />
        ))}
      </ul>
      {picked.length > 0 && picked.length < open.length && <p className="bf-hint">Lo que queda sin marcar se descarta.</p>}
      {error && (
        <p className="tot crit" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

function Proposed({ p, picked, disabled, onPick }: { p: ProposedIssueView; picked: boolean; disabled: boolean; onPick: () => void }) {
  const shell = useShell();
  const [whole, setWhole] = useState(false);
  const title = <b>{p.title}</b>;

  return (
    <li className={p.status === 'discarded' ? 'out' : undefined}>
      {p.canDecide ? (
        <label>
          <input type="checkbox" checked={picked} disabled={disabled} onChange={onPick} />
          {title}
        </label>
      ) : (
        <span className="st">
          <Glyph name={p.status === 'discarded' ? 'close' : p.status === 'created' ? 'check' : 'todo'} />
          {title}
        </span>
      )}
      <small>{[repoShort(p.repo), p.type, p.reason].filter(Boolean).join(' · ')}</small>
      {p.issue ? (
        <a
          className="cv-next"
          href={itemPath(p.issue.id)}
          onClick={(e) => {
            e.preventDefault();
            shell.openItem(p.issue!.id);
          }}
        >
          Seguir en {p.issue.ref}
        </a>
      ) : (
        <button type="button" className="bf-more" aria-expanded={whole} onClick={() => setWhole(!whole)}>
          {whole ? 'Ocultar el issue' : 'Ver el issue completo'} <Chevron open={whole} />
        </button>
      )}
      {whole && !p.issue && (
        <div className="whole">
          <Md text={p.body} repo={p.repo} />
        </div>
      )}
    </li>
  );
}
