import type { Row } from '@apps/dashboard/src/pages/requests/model.js';
import { FilterBar } from './FilterBar.js';

// Pendientes by default (#158): the closed ones, in Cerrados or Todos.
const FILTERS: Array<[Filter, string] | null> = [
  ['turn', 'Te toca a ti'],
  ['pend', 'Pendientes'],
  null,
  ['prio', 'Prioritarios'],
  ['person', 'Esperan a la persona'],
  ['ronin', 'En curso'],
  ['team', 'Esperan al equipo'],
  null,
  ['cerrados', 'Cerrados'],
  ['todos', 'Todos'],
];
export type Filter = 'turn' | 'pend' | 'prio' | 'person' | 'ronin' | 'team' | 'cerrados' | 'todos';

export function Filters({ filter, groups, pick }: { filter: Filter; groups: Record<Filter, Row[]>; pick: (filter: Filter) => void }) {
  return <FilterBar filters={FILTERS} filter={filter} count={(id) => groups[id].length} pick={pick} />;
}
