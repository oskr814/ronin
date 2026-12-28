import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setDb, type Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { RunRecord } from './run-record.js';

// A run asked for by an alias says the version it runs with. Invented data.
describe.skipIf(!TEST_DATABASE_URL)('the model of a run, on its row', () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-model-'));
    ({ db, drop } = await testDb());
    setDb(db);
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  const modelOf = async (runId: string) => (await db.selectFrom('runs').select('model').where('run_id', '=', runId).executeTakeFirst())?.model;

  it('is the one asked for until the agent says its own, while it still runs', async () => {
    const record = RunRecord.start({ repo: 'northwind/shoppingcart', taskType: 'plan', label: 'ENG-12', model: 'opus', account: 'a', worktree: '/w' });
    await expect.poll(() => modelOf(record.runId)).toBe('opus');

    record.result({ sessionId: 's', model: 'Opus 5.6' });

    await expect.poll(() => modelOf(record.runId)).toBe('Opus 5.6');
    await record.end('ok');
    expect(await modelOf(record.runId)).toBe('Opus 5.6');
  });
});
