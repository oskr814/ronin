import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { blockPlan } from '@domains/spec/approve.js';
import { createSession, getSession } from '@domains/spec/store.js';
import { retrySpec } from './retry.js';

// Volver a intentar, on an issue whose approved spec couldn't start its work.
describe.skipIf(!TEST_DATABASE_URL)('starting again the work of an approved spec', () => {
  const db = useTestDb(['spec_sessions', 'jobs']);
  const REPO = 'northwind/shoppingcart';

  it('leaves it waiting, without the error, and asks for the tick; a second time is refused', async () => {
    // Arrange
    const session = await createSession(db(), {
      repo: REPO,
      issue: 'eng-12',
      issueNumber: null,
      issueKey: 'ENG-12',
      workId: null,
      item: 'shoppingcart/ENG-12',
      appName: null,
      requestedBy: 'ana-dev',
      branch: 'ronin/eng-12/spec',
      specDir: '.ronin-spec/shoppingcart/2026-12-21-descuentos',
      specRepo: '7',
    });
    await db().updateTable('spec_sessions').set({ status: 'closed' }).where('id', '=', session.id).execute();
    await blockPlan(db(), session.id, 'Linear: no');

    // Act
    await retrySpec(db(), REPO, 'eng-12', 'ana-dev');
    const again = retrySpec(db(), REPO, 'eng-12', 'ana-dev');

    // Assert
    await expect(again).rejects.toThrow('El trabajo de este spec ya no está detenido.');
    expect(await getSession(db(), session.id)).toMatchObject({ planState: 'waiting', error: null });
    expect(await db().selectFrom('jobs').select(['kind', 'repo']).execute()).toEqual([{ kind: 'tick', repo: REPO }]);
  });
});
