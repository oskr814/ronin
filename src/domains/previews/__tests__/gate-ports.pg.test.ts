import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { readPorts } from '../gate/ports.js';

describe.skipIf(!TEST_DATABASE_URL)('the ports of every preview up', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, drop } = await testDb());
    setDb(db);
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  it("are of all the repos, the first through the chat's proxy, and none of a paused one", async () => {
    // Arrange
    const row = (repo: string, pr: number, status: string, state: object) => ({ repo, pr, status, dir: `/w/${pr}`, state: JSON.stringify(state) });
    await db
      .insertInto('pr_previews')
      .values([
        row('northwind/shoppingcart', 7, 'up', {
          liveProxy: 7000,
          published: [
            { public: 20001, local: 5173 },
            { public: 20002, local: 8080 },
          ],
        }),
        row('contoso/contoso', 7, 'up', { published: [{ public: 20003, local: 3000 }] }),
        row('contoso/contoso', 8, 'paused', { published: [{ public: 20004, local: 3001 }] }),
        row('contoso/contoso', 9, 'up', {}),
      ])
      .execute();

    // Act
    const ports = await readPorts();

    // Assert
    expect(Object.fromEntries(ports)).toEqual({
      20001: { repo: 'northwind/shoppingcart', pr: 7, local: 7000 },
      20002: { repo: 'northwind/shoppingcart', pr: 7, local: 8080 },
      20003: { repo: 'contoso/contoso', pr: 7, local: 3000 },
    });
  });
});
