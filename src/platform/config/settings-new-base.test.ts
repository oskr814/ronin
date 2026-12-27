import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from '../logger.js';

const failing = vi.hoisted(() => ({ error: new Error() as Error & { code?: string } }));
vi.mock('../db/db.js', () => ({
  getDb: () => ({
    selectFrom: () => {
      throw failing.error;
    },
  }),
}));

const { readSettings } = await import('./settings-store.js');

afterEach(() => vi.restoreAllMocks());

describe('the settings when the database has none to give', () => {
  it("doesn't call it an error when the database is new, without its tables", async () => {
    const [error, info] = [vi.spyOn(log, 'error').mockImplementation(() => {}), vi.spyOn(log, 'info').mockImplementation(() => {})];
    failing.error = Object.assign(new Error('relation "settings" does not exist'), { code: '42P01' });

    const read = await readSettings();

    expect(read).toEqual({ values: {} });
    expect(error).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledOnce();
  });

  it('logs an error when it does not answer', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    failing.error = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });

    const read = await readSettings();

    expect(read).toEqual({ values: {} });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
  });
});
