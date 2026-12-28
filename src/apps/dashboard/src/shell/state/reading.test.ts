// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { knowItem } from './items.js';
import { loadRuns, refresh } from './reading.js';
import { S, SNAPSHOT_KEY, queryClient } from './store.js';

// The runs of the part of a spec that's open: its page hears of a new one by
// its spec, the only one of the two in the snapshot. Invented data.
const REPO = 'northwind/shoppingcart';
const PART = `${REPO}#13`;
let last = 'r1';
let reads = 0;
const snapshot = () => ({
  items: [
    { id: `${REPO}#12`, repo: REPO, number: 12, kind: 'issue', lastRun: { runId: last }, slices: [{ index: 0, prNumber: 40, issue: { id: PART } }] },
    { id: `${REPO}#20`, repo: REPO, number: 20, kind: 'issue', lastRun: { runId: last } },
  ],
  previews: [],
  repos: [REPO],
});

beforeEach(() => {
  [last, reads] = ['r1', 0];
  queryClient.clear();
  queryClient.setQueryData(SNAPSHOT_KEY, snapshot());
  vi.stubGlobal('fetch', async (input: string) => {
    if (input !== '/api/snapshot') reads++;

    return new Response(JSON.stringify(input === '/api/snapshot' ? snapshot() : { runs: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
});
afterEach(() => {
  S.sel = null;
  S.extra = {};
  vi.unstubAllGlobals();
});

describe("a part's page", () => {
  it.each([
    ['its issue', PART, 'issue' as const],
    ['its pull request', `${REPO}#40`, 'pr' as const],
  ])('reads its runs again when its spec has a new one, once, by %s', async (_by, id, kind) => {
    // Arrange
    knowItem(id, kind);
    S.sel = id;
    await loadRuns(id);

    // Act
    await refresh();
    const same = reads;
    last = 'r2';
    await refresh();
    await refresh();

    // Assert
    expect(same).toBe(1);
    expect(reads).toBe(2);
  });
});
