import { useEffect, useState } from 'react';
import { useSession, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { useSettled } from '@apps/dashboard/src/lib/useSettled.js';
import { Avatar } from '@apps/dashboard/src/pages/item/model.js';
import { FULL, has, isTeam, limitText, loadOf, loadText, searched, shown, useChoices } from './reviewer-picker.js';

// The reviewers to ask, on the review's card: the ones proposed as chips that
// are pressed or not, each with how many reviews wait for them, and a search
// for more: the rest of the repository's team, and anybody else by their name.

const TYPING_MS = 250;
const STEPS = [1, 2, 3];

const Face = ({ name }: { name: string }) =>
  isTeam(name) ? (
    <span className="av rv-team" aria-hidden="true">
      {shown(name)[0]?.toUpperCase()}
    </span>
  ) : (
    <Avatar login={name} />
  );

const Load = ({ n }: { n: number }) => (
  <span className={`rp-load${n >= FULL ? ' full' : ''}`} aria-hidden="true">
    {STEPS.map((step) => (
      <i key={step} className={n >= step ? 'on' : undefined} />
    ))}
  </span>
);

function Search({ item, names, onPick, onClose }: { item: string; names: string[]; onPick: (name: string) => void; onClose: () => void }) {
  const loads = useSnapshot().reviews?.loads ?? {};
  const me = useSession().me ?? '';
  const [text, setText] = useState('');
  const asked = useSettled(text.trim(), TYPING_MS);
  const q = useChoices(item, asked, true);
  const team = useChoices(item, '', true).data?.team;
  // While it searches, what's left from the search before isn't said to match.
  const found = searched({
    text: text.trim(),
    found: team && (q.isPlaceholderData || asked !== text.trim()) ? undefined : q.data,
    team,
    loads,
    not: names,
    me,
  });
  // Without a search, what's kept is all there is to list.
  const limited = asked && !q.isPlaceholderData ? q.data?.limitedUntil : undefined;
  const searching = q.isFetching || asked !== text.trim();

  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!(e.target as Element).closest('.rp-more')) onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;

      e.stopPropagation();
      onClose();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc, true);

    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc, true);
    };
  }, [onClose]);

  const row = (name: string) => (
    <button key={name} type="button" title={isTeam(name) ? 'Un equipo' : loadText(loadOf(loads, name))} onClick={() => onPick(name)}>
      <Face name={name} />
      <span className="nm">{shown(name)}</span>
      {isTeam(name) ? <span className="m">equipo</span> : <Load n={loadOf(loads, name)} />}
    </button>
  );

  return (
    <div className="rp-search" role="dialog" aria-label="Buscar revisores">
      <input
        className="aj-in"
        type="search"
        aria-label="Buscar a una persona o un equipo"
        placeholder="Persona o equipo"
        autoComplete="off"
        spellCheck={false}
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="rp-found">
        {found.names.map(row)}
        {found.outside.length > 0 && <p className="m">Fuera del equipo</p>}
        {found.outside.map(row)}
        {limited && (
          <p className="m" role="status">
            {limitText(limited, Boolean(team))}
          </p>
        )}
        {!limited && !found.names.length && !found.outside.length && (
          <p className="m" role="status">
            {q.error
              ? `No se pudo buscar: ${q.error.message}`
              : searching
                ? 'Buscando…'
                : team && !asked
                  ? 'No queda nadie del equipo.'
                  : 'Nadie más coincide.'}
          </p>
        )}
      </div>
    </div>
  );
}

export function ReviewerPicker({
  item,
  names,
  chosen,
  busy,
  onToggle,
}: {
  item: string;
  names: string[];
  chosen: string[];
  busy: boolean;
  onToggle: (name: string) => void;
}) {
  const loads = useSnapshot().reviews?.loads ?? {};
  const [searching, setSearching] = useState(false);

  return (
    <span className="rp">
      {names.map((name) => (
        <button
          key={name}
          type="button"
          className="btn-s rp-who"
          aria-pressed={has(chosen, name)}
          disabled={busy}
          title={isTeam(name) ? 'Un equipo' : loadText(loadOf(loads, name))}
          onClick={() => onToggle(name)}
        >
          <Face name={name} />
          <span className="rp-name">
            {shown(name)}
            {!isTeam(name) && <Load n={loadOf(loads, name)} />}
          </span>
        </button>
      ))}
      <span className="rp-more">
        <button
          type="button"
          className="btn-s rp-add"
          aria-label="Buscar a otra persona o a un equipo"
          title="Buscar a otra persona o a un equipo"
          aria-haspopup="dialog"
          aria-expanded={searching}
          disabled={busy}
          onClick={() => setSearching(!searching)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        {searching && (
          <Search
            item={item}
            names={names}
            onClose={() => setSearching(false)}
            onPick={(name) => {
              onToggle(name);
              setSearching(false);
            }}
          />
        )}
      </span>
    </span>
  );
}
