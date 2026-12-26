import { Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Tracker, TrackerPlace, WhoTheyAre } from './model.js';
import { PersonFromList } from './PersonFromList.js';
import { PersonSearch } from './PersonSearch.js';

// Who the person is in the tracker of each workspace (#713, #1371): what
// they delegate is assigned to that account there. Each workspace's people
// are read apart, so Perfil shows without waiting for any tracker.

interface Props {
  title: string;
  lead: string;
  // «equipo ENG», «proyecto APP».
  scope: string;
  tracker: Tracker;
  list: TrackerPlace[];
  mine?: WhoTheyAre;
  onChoose: (key: string, id: string | null) => void;
}

export function TrackerPeople({ title, lead, scope, tracker, list, mine, onChoose }: Props) {
  if (!list.length) return null;

  return (
    <Sec title={title} lead={lead}>
      {list.map((place) => {
        // The workspace's, or what was chosen before in one of its repos.
        const chosen = mine?.[place.key] ?? place.repos.map((r) => mine?.[r]).find(Boolean);
        const where = [place.workspace, `${scope} ${place.team}`, place.group && `equipo ${place.group}`].filter(Boolean).join(' · ');
        const props = { tracker, place, where, chosen, onChoose: (id: string | null) => onChoose(place.key, id) };

        return place.listed ? <PersonFromList key={place.key} {...props} /> : <PersonSearch key={place.key} {...props} />;
      })}
    </Sec>
  );
}
