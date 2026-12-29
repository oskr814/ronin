import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { notifyChange } from '@platform/events/changes.js';
import { retryPlan, stalledSpecs } from '@domains/spec/approve.js';
import { enqueue } from '@apps/api/jobs/store.js';
import { ActionError } from '@apps/api/dashboard/items/actions/view.js';

// Volver a intentar, on an issue whose approved spec couldn't start its work:
// from its page's head or its chat, the same.
export async function retrySpec(db: Db, repo: string, issue: string | null, login: string): Promise<void> {
  const stalled = (await stalledSpecs(db, repo)).find((s) => s.issue === issue);
  if (!stalled || !(await retryPlan(db, stalled.id))) throw new ActionError('El trabajo de este spec ya no está detenido.');

  await enqueue(db, 'tick', { repo, dedupeKey: `tick:${repo}` }).catch((error) =>
    log.error(`spec ${issue}: no se pudo poner el tick en cola, arranca en el próximo`, error),
  );
  notifyChange({ type: 'github', repo });
  log.info(`tablero: ${login} volvió a intentar el trabajo del spec de ${issue} en ${repo}`);
}
