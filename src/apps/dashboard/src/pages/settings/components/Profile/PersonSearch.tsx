import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSettled } from '@apps/dashboard/src/lib/useSettled.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import { PeopleError } from './PeopleError.js';
import type { PersonProps } from './PersonFromList.js';
import { peopleQuery } from './query.js';

const TYPING_MS = 250;
// The server asks JIRA from as many letters.
const MIN_QUERY = 2;

// Someone of a JIRA project without a team: there can be a thousand, so
// they're searched by name, and only what's written is asked.
export function PersonSearch({ tracker, place, where, chosen, onChoose }: PersonProps) {
  const [text, setText] = useState('');
  const typed = text.trim();
  const asked = useSettled(typed, TYPING_MS);
  const people = useQuery({ ...peopleQuery(tracker, place.key, asked), enabled: asked.length >= MIN_QUERY });
  const searching = typed.length >= MIN_QUERY && (asked !== typed || people.isFetching);
  const found = typed.length >= MIN_QUERY && asked === typed ? (people.data ?? []) : [];

  return (
    <Row
      label={place.name}
      desc={where}
      ctl={
        chosen ? (
          <span className="aj-ctl-row">
            <span>{chosen.name ?? 'Cuenta elegida'}</span>
            <button type="button" className="btn-s" aria-label={`Quitar tu usuario en ${place.team}`} onClick={() => onChoose(null)}>
              Quitar
            </button>
          </span>
        ) : (
          <span className="aj-ro">Sin elegir</span>
        )
      }
      wide={
        <div className="lvx-search">
          <input
            className="aj-in"
            type="search"
            {...{ [`data-aj${tracker}`]: place.key }}
            aria-label={`Buscar tu usuario en ${place.team}`}
            placeholder="Tu nombre en JIRA"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          {searching ? (
            <small role="status">Buscando…</small>
          ) : typed.length < MIN_QUERY ? null : people.error ? (
            <PeopleError error={people.error} busy={people.isFetching} onRetry={() => void people.refetch()} />
          ) : found.length ? (
            <ul className="lvx-results">
              {found.map((x) => (
                <li key={x.id}>
                  <span>{x.name}</span>
                  <button type="button" className="btn-s" aria-label={`Elegir a ${x.name}`} onClick={() => onChoose(x.id)}>
                    Elegir
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <small role="status">Nadie a quien se le pueda asignar algo en {place.team} coincide.</small>
          )}
        </div>
      }
    />
  );
}
