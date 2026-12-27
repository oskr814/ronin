import { useQuery } from '@tanstack/react-query';
import { onCommit, Row } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Tracker, TrackerPlace } from './model.js';
import { PeopleError } from './PeopleError.js';
import { peopleQuery } from './query.js';

export interface PersonProps {
  tracker: Tracker;
  place: TrackerPlace;
  // «contoso.atlassian.net · proyecto APP».
  where: string;
  chosen?: { id: string; name?: string };
  onChoose: (id: string | null) => void;
}

// Someone of the workspace's team, from its list.
export function PersonFromList({ tracker, place, where, chosen, onChoose }: PersonProps) {
  const people = useQuery(peopleQuery(tracker, place.key));
  const list = people.data ?? [];
  // The one chosen stays chosen while the list is read, and if they're no longer in it.
  const missing = chosen && !list.some((x) => x.id === chosen.id) ? [{ id: chosen.id, name: chosen.name ?? 'La cuenta elegida' }] : [];

  return (
    <Row
      label={place.name}
      desc={where}
      ctl={
        <select
          // Drawn again once its options are there.
          key={people.data ? 'read' : 'reading'}
          className="aj-in"
          {...{ [`data-aj${tracker}`]: place.key }}
          aria-label={`Tu usuario en ${place.team}`}
          disabled={!people.data}
          defaultValue={chosen?.id ?? ''}
          ref={onCommit((el) => onChoose(el.value || null))}
        >
          <option value="">{people.isFetching && !people.data ? 'Leyendo…' : 'Sin elegir'}</option>
          {[...missing, ...list].map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      }
      wide={people.error && !people.data ? <PeopleError error={people.error} busy={people.isFetching} onRetry={() => void people.refetch()} /> : null}
    />
  );
}
