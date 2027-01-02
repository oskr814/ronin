import type { Db } from '@platform/db/db.js';
import type { Found } from './found.js';
import { toldOf } from './store.js';

const TRIES = 3;

// Those that weren't told, or couldn't be and can be tried again.
export async function untold(db: Db, login: string, found: Found[], keyOf: (found: Found) => string): Promise<Found[]> {
  const told = await toldOf(db, login, found.map(keyOf));

  return found.filter((one) => {
    const last = told.get(keyOf(one));

    return !last || (last.status === 'failed' && last.tries < TRIES);
  });
}
