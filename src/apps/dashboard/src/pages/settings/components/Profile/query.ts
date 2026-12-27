import { client, ok } from '@apps/dashboard/src/api.js';
import type { Person, Tracker } from './model.js';

// A workspace's people in its tracker: its list, or the ones `q` finds.
export const peopleQuery = (tracker: Tracker, key: string, q = '') => ({
  queryKey: ['tracker-people', tracker, key, q],
  queryFn: async () =>
    ((await ok(client.api.settings.profile.people.$get({ query: { tracker, key, ...(q ? { q } : {}) } }))) as unknown as { people: Person[] }).people,
  staleTime: 60_000,
});
