import { describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@platform/events/bus.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { ChangeProbe, CheckState, CheckTimes, ListMove } from '@platform/integrations/github/probe.js';
import type { WatchLine } from '@platform/watch-report.js';
import { QUIET_MS, WORKING_EVERY_MS } from './cadence.js';
import { GithubWatch, LIST_IDLE_MS, LIST_WAITING_MS, type GithubWatchDeps } from './github.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const T0 = Date.parse('2026-12-22T12:00:00Z');
const REPO = 'contoso/contoso';

// contoso has a work waiting and one open pull request, #7.
function world(over: Partial<GithubWatchDeps> = {}) {
  const asked: string[] = [];
  const told: LiveEvent[] = [];
  const ticked: string[] = [];
  const closed: string[] = [];
  const ran: string[] = [];
  const state = {
    viewing: new Set<string>(),
    headSha: 'a1',
    listChanged: false,
    moves: [] as ListMove[],
    updatedAt: T0 - 60_000,
    probe: {} as Partial<ChangeProbe>,
    checks: 'success' as CheckState,
    times: { startedAt: null, pendingSince: null, endedAt: null } as CheckTimes,
  };
  const queries: string[] = [];
  const deps: GithubWatchDeps = {
    repos: async () => [REPO, 'northwind/shoppingcart'],
    changes: async () => [{ repo: REPO, number: 7, headSha: state.headSha }],
    viewing: async () => state.viewing,
    waiting: async (repo) => repo === REPO,
    kind: async () => 'issues',
    list: async (repo) => {
      asked.push(repo);
      return { changed: state.listChanged, numbers: state.listChanged ? [3] : [], moves: state.moves, seen: { etag: 'W/"1"', at: null, items: [] } };
    },
    changesOf: async (repo, last) => {
      queries.push(repo);
      const seen = { print: '', updatedAt: state.updatedAt, sha: state.headSha, counts: '', checks: state.checks };
      return new Map(
        [...last.keys()].map((number) => {
          asked.push(`${repo}#${number}`);
          return [number, { changed: false, decides: false, open: true, seen, ...state.probe }];
        }),
      );
    },
    checkTimes: vi.fn(async () => state.times),
    typical: async () => new Map(),
    learn: vi.fn(async () => undefined),
    tell: (event) => void told.push(event),
    tick: async (repo) => void ticked.push(repo),
    closed: async (repo, number) => void closed.push(`${repo}#${number}`),
    moved: async (repo, number, pushed) => void ran.push(`${repo}#${number}${pushed ? ' pushed' : ''}`),
    ...over,
  };

  return { watch: new GithubWatch(deps), deps, state, asked, told, ticked, closed, ran, queries, clear: () => asked.splice(0) };
}

describe('what changes on GitHub outside ronin (#1293)', () => {
  it('asks for each list by what waits in it', async () => {
    const { watch, asked, clear } = world({ changes: async () => [] });
    await watch.pass(T0);
    clear();

    await watch.pass(T0 + LIST_WAITING_MS);
    await watch.pass(T0 + LIST_IDLE_MS);

    expect(asked).toEqual([REPO, REPO, 'northwind/shoppingcart']);
  });

  it('asks at once for what someone just opened', async () => {
    const { watch, state, asked, clear } = world();
    await watch.pass(T0);
    clear();
    state.viewing = new Set([REPO, `${REPO}#7`]);

    await watch.pass(T0 + 1_000);
    await watch.pass(T0 + 2_000);

    expect(asked.sort()).toEqual([REPO, `${REPO}#7`]);
  });

  it('tells the dashboard what moved, and runs only the pull request the planner waits for (#1476)', async () => {
    const { watch, state, told, ticked, ran } = world();
    await watch.pass(T0);
    state.probe = { changed: true, decides: false };
    await watch.pass(T0 + 60_000);
    const forOneCheck = [...ran];
    state.probe = { changed: true, decides: true };

    await watch.pass(T0 + 120_000);

    expect(told).toEqual([
      { type: 'github', repo: REPO, numbers: [7] },
      { type: 'github', repo: REPO, numbers: [7] },
    ]);
    expect([forOneCheck, ran, ticked]).toEqual([[], [`${REPO}#7`], []]);
  });

  it('says when what moved is a push, which also moves its preview', async () => {
    const { watch, state, ran } = world();
    await watch.pass(T0);
    state.headSha = 'b2';
    state.probe = { changed: true, decides: true };

    await watch.pass(T0 + 5_000);

    expect(ran).toEqual([`${REPO}#7 pushed`]);
  });

  describe('what moved in the list (#1476)', () => {
    const move = (number: number, pull = true): ListMove => ({ number, updatedAt: T0 + 30_000, pull, openedAt: null });

    it("runs someone else's pull request, and asks for the model's own at once", async () => {
      // Arrange
      const { watch, state, ran, ticked, asked, clear } = world();
      await watch.pass(T0);
      await watch.pass(T0 + 15_000);
      await watch.pass(T0 + 45_000);
      state.listChanged = true;
      state.moves = [move(7), move(9)];
      await watch.pass(T0 + LIST_WAITING_MS);
      state.listChanged = false;
      clear();

      // Act
      await watch.pass(T0 + LIST_WAITING_MS + 5_000);

      // Assert
      expect([ran, ticked]).toEqual([[`${REPO}#9 pushed`], []]);
      expect(asked).toEqual([`${REPO}#7`]);
    });

    it('is a tick of the repository when an issue moved, or too many at once', async () => {
      const [issue, many] = [world(), world()];
      issue.state.moves = [move(3, false), move(9)];
      many.state.moves = [11, 12, 13, 14, 15, 16].map((n) => move(n));

      for (const { watch, state } of [issue, many]) {
        await watch.pass(T0);
        state.listChanged = true;
        await watch.pass(T0 + LIST_WAITING_MS);
      }

      expect([issue.ticked, issue.ran]).toEqual([[REPO], []]);
      expect([many.ticked, many.ran]).toEqual([[REPO], []]);
    });
  });

  it('finds a change again when its run could not be queued', async () => {
    // Arrange
    let fails = true;
    const ran: number[] = [];
    const { watch, state } = world({
      moved: async (_repo, number) => {
        if (fails) throw new Error('sin base');
        ran.push(number);
      },
    });
    await watch.pass(T0);
    state.probe = { changed: true, decides: true };
    await watch.pass(T0 + 15_000);
    fails = false;

    // Act
    await watch.pass(T0 + 75_000);

    // Assert
    expect(ran).toEqual([7]);
  });

  it('asks right after ronin pushes', async () => {
    const { watch, state, asked, clear } = world();
    await watch.pass(T0);
    clear();
    state.headSha = 'b2';

    await watch.pass(T0 + 5_000);

    expect(asked).toEqual([`${REPO}#7`]);
  });

  it('stops asking for one that merged or closed', async () => {
    const { watch, state, asked, clear } = world();
    state.probe = { open: false };
    await watch.pass(T0);
    clear();

    await watch.pass(T0 + 60 * 60_000);

    expect(asked).toEqual([REPO, 'northwind/shoppingcart']);
  });

  it('gives one that merged its own run, once, also when it was over before the first look', async () => {
    // Arrange
    const seenOpen = world();
    await seenOpen.watch.pass(T0);
    seenOpen.state.probe = { changed: true, decides: true, open: false };
    const alreadyOver = world();
    alreadyOver.state.probe = { open: false };

    // Act
    for (const { watch } of [seenOpen, alreadyOver]) {
      await watch.pass(T0 + 60_000);
      await watch.pass(T0 + 60 * 60_000);
    }

    // Assert
    expect([seenOpen.closed, alreadyOver.closed]).toEqual([[`${REPO}#7`], [`${REPO}#7`]]);
  });

  it("gives no run to someone else's that merged", async () => {
    // Arrange
    const { watch, state, closed } = world({ changes: async () => [], shown: async () => [{ repo: REPO, number: 9, headSha: 'a1', checking: true }] });
    state.viewing = new Set([REPO, `${REPO}#9`]);
    state.probe = { changed: true, decides: true, open: false };

    // Act
    await watch.pass(T0);

    // Assert
    expect(closed).toEqual([]);
  });

  it("learns how long the repository's checks take when it sees them end", async () => {
    const { watch, state, deps } = world();
    state.checks = 'pending';
    state.times = { startedAt: T0, pendingSince: T0, endedAt: null };
    await watch.pass(T0);
    state.checks = 'success';
    state.times = { startedAt: T0, pendingSince: null, endedAt: T0 + 480_000 };

    await watch.pass(T0 + 500_000);
    await watch.pass(T0 + 900_000);

    expect(vi.mocked(deps.learn).mock.calls).toEqual([[REPO, 480_000]]);
  });

  it("follows someone else's checks only while they run and someone looks, without a tick", async () => {
    // Arrange
    const others = [
      { repo: REPO, number: 20, headSha: 'c3', checking: true },
      { repo: REPO, number: 21, headSha: 'd4', checking: false },
    ];
    const { watch, state, asked, told, ticked, clear } = world({ changes: async () => [], shown: async () => others });
    await watch.pass(T0);
    const alone = asked.filter((what) => what.includes('#'));
    clear();
    state.viewing = new Set([REPO]);

    // Act
    await watch.pass(T0 + 5_000);

    // Assert
    expect(alone).toEqual([]);
    expect(asked.filter((what) => what.includes('#'))).toEqual([`${REPO}#20`]);
    // They had ended before the first look: the list still shows them running.
    expect(told).toEqual([{ type: 'github', repo: REPO, numbers: [20] }]);
    expect(ticked).toEqual([]);
  });

  it('with webhooks, says nothing of a change a delivery already brought (#617)', async () => {
    const delivered = { at: null as Date | null };
    const { watch, state, told, ran } = world({ delivered: async () => delivered.at });
    await watch.pass(T0);
    state.probe = { changed: true, decides: true };
    delivered.at = new Date(T0 + 30_000);
    await watch.pass(T0 + 60_000);
    const withDelivery = [told.length, ran.length];

    await watch.pass(T0 + 120_000);

    expect(withDelivery).toEqual([0, 0]);
    expect([told.length, ran.length]).toEqual([1, 1]);
  });

  it('waits for GitHub to give calls back when it runs out, and goes on with the rest', async () => {
    const failing = new IntegrationError('rate_limited', 'sin cuota', { resetAt: new Date(T0 + 20 * 60_000) });
    let tries = 0;
    const { watch, asked } = world({
      changesOf: async () => {
        tries++;
        throw failing;
      },
    });
    await watch.pass(T0);

    await watch.pass(T0 + 19 * 60_000);
    await watch.pass(T0 + 21 * 60_000);

    expect(tries).toBe(2);
    expect(asked).toContain(REPO);
  });

  it("asks every half hour for someone else's pull request that was being worked with, and keeps the pace of the model's", async () => {
    // Arrange
    const other = 'northwind/shoppingcart#8';
    const shown = async () => [8, 9].map((number) => ({ repo: 'northwind/shoppingcart', number, headSha: 'b1', checking: false }));
    const { watch, asked, clear } = world({ shown, working: async () => new Set([other, `${REPO}#7`]) });
    await watch.pass(T0);
    const first = clear().filter((key) => key.includes('#'));

    // Act
    await watch.pass(T0 + QUIET_MS);
    const early = clear().filter((key) => key.includes('#'));
    await watch.pass(T0 + WORKING_EVERY_MS);

    // Assert
    expect(first.sort()).toEqual([`${REPO}#7`, other]);
    expect(early).toEqual([`${REPO}#7`]);
    expect(asked).toContain(other);
  });

  describe('the pull requests of a repository, together (#1580)', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ repo: REPO, number: i + 1, headSha: 'a1' }));

    it('asks for six in one query each time, besides the list', async () => {
      const { watch, queries, state } = world({ changes: async () => six });
      state.viewing = new Set([REPO, `${REPO}#1`]);
      await watch.pass(T0);

      await watch.pass(T0 + 15_000);

      expect(queries).toEqual([REPO, REPO]);
    });

    it('spaces the ones that do not move, though a list shows them, and keeps the pace of the open page', async () => {
      const { watch, asked, clear, state } = world({ changes: async () => six });
      state.viewing = new Set([REPO, `${REPO}#1`]);
      const HOUR = 60 * 60_000;
      for (let at = 0; at < HOUR; at += 5_000) await watch.pass(T0 + at);
      clear();

      for (let at = HOUR; at < 2 * HOUR; at += 5_000) await watch.pass(T0 + at);

      const times = (number: number) => asked.filter((key) => key === `${REPO}#${number}`).length;
      expect(times(1)).toBe(240);
      // Every minute, or halfway there when it goes along with the page's.
      expect(times(2)).toBeLessThanOrEqual(120);
    });

    it('one whose checks have been running for weeks does not keep the fast pace', async () => {
      const { watch, asked, clear, state, deps } = world({ changes: async () => six.slice(0, 1) });
      state.viewing = new Set([REPO]);
      state.checks = 'pending';
      state.times = { startedAt: T0 - 40 * 24 * 60 * 60_000, pendingSince: T0 - 40 * 24 * 60 * 60_000, endedAt: null };
      for (let at = 0; at < 60 * 60_000; at += 5_000) await watch.pass(T0 + at);
      clear();

      for (let at = 60 * 60_000; at < 120 * 60_000; at += 5_000) await watch.pass(T0 + at);

      expect(asked.filter((key) => key.includes('#'))).toHaveLength(60);
      expect(deps.checkTimes).toHaveBeenCalledTimes(1);
    });

    it('goes on with the rest when one can not be read', async () => {
      const { watch, told, state } = world({
        changes: async () => six.slice(0, 2),
        changesOf: async (_repo, last) => {
          const seen = { print: '', updatedAt: T0, sha: 'a1', counts: '', checks: 'success' as CheckState };
          return new Map([...last.keys()].map((n) => [n, n === 1 ? null : { changed: last.get(n) !== null, decides: false, open: true, seen }]));
        },
      });
      state.viewing = new Set([REPO]);
      await watch.pass(T0);

      await watch.pass(T0 + 30_000);

      expect(told).toEqual([{ type: 'github', repo: REPO, numbers: [2] }]);
    });
  });

  describe('how late it sees each change (#1476)', () => {
    const measuring = (over: Partial<GithubWatchDeps> = {}) => {
      const lines: WatchLine[] = [];
      const seen = () => lines.filter((l) => l.kind === 'seen');

      return { ...world({ measure: (line) => void lines.push(line), ...over }), lines, seen };
    };

    it('counts from when it happened, once though the list and its own query both see it', async () => {
      // Arrange
      const { watch, state, seen } = measuring();
      await watch.pass(T0);
      state.updatedAt = T0 + 20_000;
      state.listChanged = true;
      state.moves = [{ number: 7, updatedAt: T0 + 20_000, pull: true, openedAt: null }];
      state.probe = { changed: true, decides: true };

      // Act
      await watch.pass(T0 + 60_000);
      await watch.pass(T0 + 120_000);

      // Assert
      expect(seen()).toEqual([{ kind: 'seen', repo: REPO, what: 'pull', lateMs: 40_000, delivered: false, viewed: false }]);
    });

    it('measures what a webhook brought first too, and the tick it spared', async () => {
      const { watch, state, lines, ran } = measuring({ delivered: async () => new Date(T0 + 30_000) });
      await watch.pass(T0);
      state.updatedAt = T0 + 20_000;
      state.probe = { changed: true, decides: true };

      await watch.pass(T0 + 60_000);

      expect(ran).toEqual([]);
      expect(lines).toEqual([
        { kind: 'tick', repo: REPO, delivered: true },
        { kind: 'seen', repo: REPO, what: 'pull', lateMs: 40_000, delivered: true, viewed: false },
      ]);
    });

    it('counts the checks from when they ended, asking for their times once', async () => {
      const { watch, state, seen, deps } = measuring();
      state.checks = 'pending';
      state.times = { startedAt: T0, pendingSince: T0, endedAt: null };
      await watch.pass(T0);
      state.checks = 'success';
      state.times = { startedAt: T0, pendingSince: null, endedAt: T0 + 50_000 };
      vi.mocked(deps.checkTimes).mockClear();

      await watch.pass(T0 + 60_000);

      expect(seen()).toEqual([{ kind: 'seen', repo: REPO, what: 'checks', lateMs: 10_000, delivered: false, viewed: false }]);
      expect(deps.checkTimes).toHaveBeenCalledTimes(1);
    });

    it("counts a pull request someone else opened, not the model's nor an issue", async () => {
      const { watch, state, seen } = measuring();
      await watch.pass(T0);
      state.listChanged = true;
      state.moves = [
        { number: 7, updatedAt: T0 + 30_000, pull: true, openedAt: T0 + 30_000 },
        { number: 8, updatedAt: T0 + 30_000, pull: false, openedAt: null },
        { number: 9, updatedAt: T0 + 55_000, pull: true, openedAt: T0 + 30_000 },
      ];

      await watch.pass(T0 + 60_000);

      expect(seen().filter((l) => l.repo === REPO)).toEqual([{ kind: 'seen', repo: REPO, what: 'opened', lateMs: 30_000, delivered: false, viewed: false }]);
    });

    it("leaves out ronin's own push, which is asked for at once", async () => {
      const { watch, state, seen } = measuring();
      await watch.pass(T0);
      state.headSha = 'b2';
      state.updatedAt = T0 + 4_000;
      state.probe = { changed: true, decides: true };

      await watch.pass(T0 + 5_000);

      expect(seen()).toEqual([]);
    });
  });
});
