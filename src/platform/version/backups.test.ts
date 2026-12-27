import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readBackup } from './backups.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const TODAY = '2026-12-28T03:15:20Z';
const BEFORE = '2026-12-26T03:15:20Z';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ronin-backups-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const said = (report: object) => writeFileSync(join(dir, 'backup.json'), JSON.stringify({ state: 'done', reason: '', at: TODAY, lastAt: TODAY, ...report }));
const daily = () => writeFileSync(join(dir, 'backup-daily'), '03:15\n');

it('says there is none where nothing was backed up, or what is there is not a report', () => {
  const none = { daily: null, state: 'none', reason: '', lastAt: null };
  const empty = readBackup(dir, NOW);
  writeFileSync(join(dir, 'backup.json'), '{"state":"otra"}');

  expect([readBackup(null, NOW), empty, readBackup(dir, NOW)]).toEqual([none, none, none]);
});

it('says how the last one went, and which was the last good one', () => {
  daily();
  said({});
  const good = readBackup(dir, NOW);
  said({ state: 'failed', reason: 'database', lastAt: BEFORE });

  expect(good).toEqual({ daily: '03:15', state: 'done', reason: '', lastAt: TODAY });
  expect(readBackup(dir, NOW)).toEqual({ daily: '03:15', state: 'failed', reason: 'database', lastAt: BEFORE });
});

it('misses the daily one when it stops, and not one made by hand', () => {
  said({ at: BEFORE, lastAt: BEFORE });
  const byHand = readBackup(dir, NOW);
  daily();

  expect(byHand.state).toBe('done');
  expect(readBackup(dir, NOW)).toMatchObject({ state: 'late', lastAt: BEFORE });
});
