import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

// The installation's backups, as the dashboard shows them: made on its
// machine (scripts/backup.sh), which leaves here how the last one went.

const report = z.object({
  state: z.enum(['done', 'failed']),
  reason: z.string(),
  at: z.iso.datetime(),
  // The last good one; '' if there's none.
  lastAt: z.union([z.literal(''), z.iso.datetime()]),
});

export interface Backup {
  // At what time there's one every day; null without it.
  daily: string | null;
  // `none`: no good one is known. `late`: the daily one stopped.
  state: 'none' | 'done' | 'failed' | 'late';
  reason: string;
  lastAt: string | null;
}

// A day, and half of another for a machine that was off.
const LATE_MS = 36 * 60 * 60_000;

function read(dir: string, name: string): string | null {
  try {
    return readFileSync(join(dir, name), 'utf8').trim();
  } catch {
    return null;
  }
}

function readReport(dir: string): z.infer<typeof report> | null {
  try {
    return report.parse(JSON.parse(read(dir, 'backup.json') ?? ''));
  } catch {
    return null;
  }
}

export function readBackup(dir: string | null, now = Date.now()): Backup {
  if (!dir) return { daily: null, state: 'none', reason: '', lastAt: null };

  const said = read(dir, 'backup-daily');
  const daily = said && /^\d\d:\d\d$/.test(said) ? said : null;
  const last = readReport(dir);
  const lastAt = last?.lastAt || null;
  if (last?.state === 'failed') return { daily, state: 'failed', reason: last.reason, lastAt };
  if (daily && (!lastAt || now - Date.parse(lastAt) > LATE_MS)) return { daily, state: 'late', reason: '', lastAt };

  return { daily, state: lastAt ? 'done' : 'none', reason: '', lastAt };
}
