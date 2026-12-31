import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { summarizeWatch, watchLinesOf, watchPath, writeWatch, type WatchLine } from './watch-report.js';

const REPO = 'contoso/contoso';
const seen = (lateMs: number, over: Partial<Extract<WatchLine, { kind: 'seen' }>> = {}): WatchLine => ({
  kind: 'seen',
  repo: REPO,
  what: 'pull',
  lateMs,
  delivered: false,
  viewed: false,
  ...over,
});

describe('how late the periodic queries see a change (#1476)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('says it by what changed, apart with the dashboard open', () => {
    const lines = [
      ...Array.from({ length: 20 }, (_, i) => seen((i + 1) * 1000, { delivered: i < 5 })),
      seen(500, { viewed: true }),
      seen(9000, { what: 'checks' }),
    ];

    const { moves } = summarizeWatch(lines);

    expect(moves).toEqual([
      { what: 'pull', viewed: false, delivered: 5, count: 20, p50: 10_000, p95: 19_000, max: 20_000 },
      { what: 'pull', viewed: true, delivered: 0, count: 1, p50: 500, p95: 500, max: 500 },
      { what: 'checks', viewed: false, delivered: 0, count: 1, p50: 9000, p95: 9000, max: 9000 },
    ]);
  });

  it('counts the ticks a webhook spared, their wait and the calls per hour', () => {
    const summary = summarizeWatch([
      { kind: 'tick', repo: REPO, delivered: true },
      { kind: 'tick', repo: REPO, delivered: false },
      { kind: 'started', repo: REPO, waitMs: 2000 },
      { kind: 'started', job: 'event', repo: REPO, waitMs: 500 },
      { kind: 'calls', integration: 'github', calls: 100, unchanged: 60 },
      { kind: 'calls', integration: 'github', calls: 200, unchanged: 80 },
    ]);

    expect(summary).toEqual({
      moves: [],
      ticks: { asked: 1, silenced: 1 },
      wait: { count: 1, p50: 2000, p95: 2000, max: 2000 },
      runWait: { count: 1, p50: 500, p95: 500, max: 500 },
      calls: [{ integration: 'github', hours: 2, calls: 150, unchanged: 70 }],
    });
  });

  it('reads back what it wrote, without a line cut short', () => {
    vi.stubEnv('RONIN_LOGS_DIR', mkdtempSync(join(tmpdir(), 'ronin-watch-')));
    const now = new Date(2026, 11, 30, 12);
    writeWatch(seen(1000), now);

    const lines = watchLinesOf(`${readFileSync(watchPath('2026-12-30'), 'utf8')}{"kind":"se`);

    expect(lines).toEqual([{ ts: now.toISOString(), ...seen(1000) }]);
  });
});
