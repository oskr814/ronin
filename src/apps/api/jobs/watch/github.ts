import { log } from '@platform/logger.js';
import type { LiveEvent } from '@platform/events/bus.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import {
  NO_LIST,
  type ChangeProbe,
  type ChangeSeen,
  type CheckTimes,
  type ListMove,
  type ListProbe,
  type ListSeen,
} from '@platform/integrations/github/probe.js';
import type { WatchedMove, WatchLine } from '@platform/watch-report.js';
import type { OpenChange } from '@domains/model/watched.js';
import { SLOW_MS, STUCK_UNKNOWN_MS, VIEWED_MS, nextLook, stuck, type Viewed } from './cadence.js';

// What changes on GitHub outside ronin (#503, #1293), asked for with the
// cheap probes of platform/integrations/github/probe.ts, each when it's
// likely to have moved (cadence.ts):
//
// - Each repository's list (its issues and pull requests, whoever opened
//   them): every 30 s with the dashboard open, every minute while a work of
//   it waits for something, every 2 when neither.
// - Each open pull request of the model, until it merges or closes: its
//   review, its merge, its conflicts and its checks. Someone else's, while
//   it's looked at, or every 30 minutes if someone was working with it
//   (store.ts, workingNow). The ones of a repository go in one query (#1580).
//   One that's over gets its own run, which doesn't wait for a tick's turn.
//
// What moved is told to the dashboard (`github`, with its numbers), which
// reads it whole; and what the planner waits for runs only the flows of the
// pull request that moved, which don't wait for a tick's turn (#1476). An
// issue that moved, or many pull requests at once, queue a tick of that
// repository. The tick every tickIntervalMinutes stays: it's the
// reconciliation.
//
// With webhooks (#617) this is what covers a delivery GitHub lost: a change
// a delivery already brought asks for no other tick. It's measured all the
// same (#1476): how late it would have been seen without them.

export const LIST_WAITING_MS = 60_000;
export const LIST_IDLE_MS = 2 * 60_000;
const FAILED_MS = 60_000;
// How many are asked for at once.
const AT_ONCE = 5;
// More pull requests than these moving together (their base did) are one tick.
const MOST_RUNS = 5;

export interface GithubWatchDeps {
  repos: () => Promise<string[]>;
  changes: () => Promise<OpenChange[]>;
  // Other people's, which the dashboard also lists: only while someone looks.
  shown?: () => Promise<OpenChange[]>;
  // A project whose issues are this repository's may have changed.
  stale?: (repo: string) => Promise<void>;
  viewing: () => Promise<Set<string>>;
  // The items someone was working with, not open any more.
  working?: () => Promise<Set<string>>;
  // Whether a work of the repository waits for something outside.
  waiting: (repo: string) => Promise<boolean>;
  // Which list says what changed: its issues', or only its pull requests'
  // when its issues are in another tracker.
  kind: (repo: string) => Promise<'issues' | 'pulls'>;
  list: (repo: string, last: ListSeen, kind: 'issues' | 'pulls') => Promise<ListProbe>;
  // Each by its number, with what was last seen of it; null, one that can't be read.
  changesOf: (repo: string, last: Map<number, ChangeSeen | null>) => Promise<Map<number, ChangeProbe | null>>;
  // When a commit's checks started and ended.
  checkTimes: (repo: string, sha: string) => Promise<CheckTimes>;
  // How long each repository's checks usually take, and one more to learn from.
  typical: () => Promise<Map<string, number>>;
  learn: (repo: string, ms: number) => Promise<void>;
  tell: (event: LiveEvent) => void;
  tick: (repo: string) => Promise<void>;
  // A pull request that moved: its run.
  moved: (repo: string, number: number, pushed: boolean) => Promise<void>;
  // One of the model's merged or closed: its run, as a delivery would start it.
  closed: (repo: string, number: number) => Promise<void>;
  // With webhooks: when the repository's last delivery came, or null.
  delivered?: (repo: string) => Promise<Date | null>;
  // How late a change was seen, and the ticks it asks for.
  measure?: (line: WatchLine) => void;
}

interface Watched {
  seen: ChangeSeen | null;
  headSha: string | null;
  quiet: number;
  // When its checks started running, while they do.
  checksSince: number | null;
  nextAt: number;
  // From when it goes along if another of its repository is asked for.
  alongAt: number;
  at: number;
  viewed: Viewed;
  // Over on GitHub: the model hears of it from the tick.
  over: boolean;
}

interface Listed {
  seen: ListSeen;
  kind: 'issues' | 'pulls';
  nextAt: number;
  at: number;
  viewed: boolean;
}

interface Looked {
  change: OpenChange;
  viewed: Viewed;
}

interface Look extends Looked {
  known: Watched;
  pushed: boolean;
}

interface Moved {
  number: number;
  pushed: boolean;
}

// How a change was seen.
type Seen = Pick<Extract<WatchLine, { kind: 'seen' }>, 'delivered' | 'viewed'>;

const keyOf = ({ repo, number }: OpenChange) => `${repo}#${number}`;

const newlyWatched = ({ headSha }: OpenChange): Watched => ({
  seen: null,
  headSha,
  quiet: 0,
  checksSince: null,
  nextAt: 0,
  alongAt: 0,
  at: 0,
  viewed: null,
  over: false,
});

// The model's own (without `checking`) keep the planner's pace.
function viewedAs({ repo, number, checking }: OpenChange, viewing: Set<string>, working: Set<string>): Viewed {
  const key = `${repo}#${number}`;
  if (viewing.has(key)) return 'page';
  if (viewing.has(repo)) return 'list';

  return checking !== undefined && working.has(key) ? 'working' : null;
}

export class GithubWatch {
  private readonly changes = new Map<string, Watched>();
  private readonly lists = new Map<string, Listed>();
  // The last change measured of each of the model's: its repository's list
  // and its own query both see it, and only the first one counts.
  private readonly measured = new Map<string, number>();

  constructor(private readonly deps: GithubWatchDeps) {}

  async pass(now = Date.now()): Promise<void> {
    const [repos, viewing, working, open, typical] = await Promise.all([
      this.deps.repos(),
      this.deps.viewing(),
      this.deps.working?.() ?? new Set<string>(),
      this.deps.changes(),
      this.deps.typical(),
    ]);
    const served = new Set(repos);
    const own = new Set(open.map((c) => `${c.repo}#${c.number}`));
    const others = (viewing.size || working.size) && this.deps.shown ? await this.deps.shown() : [];
    const looked = others.filter(({ repo, number, checking }) => {
      const key = `${repo}#${number}`;
      return !own.has(key) && (viewing.has(key) || working.has(key) || (viewing.has(repo) && checking));
    });
    const watched = [...open, ...looked].filter((c) => served.has(c.repo));
    const keys = new Set(watched.map((c) => `${c.repo}#${c.number}`));
    for (const key of this.changes.keys()) if (!keys.has(key)) this.changes.delete(key);
    for (const key of this.measured.keys()) if (!own.has(key)) this.measured.delete(key);
    for (const repo of this.lists.keys()) if (!served.has(repo)) this.lists.delete(repo);

    const looks = [
      ...repos.map((repo) => () => this.lookAtList(repo, viewing.has(repo), own, now)),
      ...repos.map((repo) => () => {
        const mine = watched.filter((c) => c.repo === repo).map((change) => ({ change, viewed: viewedAs(change, viewing, working) }));

        return this.lookAtChanges(repo, mine, typical.get(repo) ?? null, now);
      }),
    ];
    for (let i = 0; i < looks.length; i += AT_ONCE) await Promise.all(looks.slice(i, i + AT_ONCE).map((look) => look()));
  }

  private async lookAtList(repo: string, viewed: boolean, own: Set<string>, now: number): Promise<void> {
    const known = this.lists.get(repo) ?? { seen: NO_LIST, kind: 'issues' as const, nextAt: 0, at: 0, viewed: false };
    // Just opened: asked for now.
    const opened = viewed && !known.viewed;
    if (!opened && now < known.nextAt) return;

    const every = viewed ? VIEWED_MS : (await this.deps.waiting(repo)) ? LIST_WAITING_MS : LIST_IDLE_MS;
    try {
      const kind = await this.deps.kind(repo);
      const { changed, numbers, moves, seen } = await this.deps.list(repo, kind === known.kind ? known.seen : NO_LIST, kind);
      this.lists.set(repo, { seen, kind, nextAt: now + every, at: now, viewed });
      if (!changed) return;

      // One of the model's says itself what moved, and is asked for now.
      const rest = moves.filter(({ number }) => {
        const key = `${repo}#${number}`;
        const change = own.has(key) ? this.changes.get(key) : undefined;
        if (!change?.seen || change.over) return true;

        change.nextAt = 0;
        return false;
      });
      const delivered = await this.tell(repo, numbers, known.at);
      if (rest.every(({ pull }) => pull) && moves.length)
        await this.run(
          repo,
          rest.map(({ number }) => ({ number, pushed: true })),
          delivered,
        );
      else await this.tick(repo, delivered);
      for (const move of moves) this.measureListed(repo, move, own, { delivered, viewed }, now);
    } catch (error) {
      this.lists.set(repo, { ...known, viewed, nextAt: now + retryIn(error, now) });
      log.error(`consultas periódicas: no se pudo ver si cambió algo en ${repo}`, error);
    }
  }

  // The ones due, in one query. One halfway to its turn goes along: it costs
  // nothing more, and next time they're due together.
  private async lookAtChanges(repo: string, all: Looked[], typicalMs: number | null, now: number): Promise<void> {
    const looks = all.map(({ change, viewed }) => {
      const known = this.changes.get(keyOf(change)) ?? newlyWatched(change);
      const opened = viewed === 'page' && known.viewed !== 'page';
      // ronin just pushed: its checks start now.
      const pushed = change.headSha !== known.headSha;

      return { change, viewed, known, pushed, due: opened || pushed || now >= known.nextAt };
    });
    const live = looks.filter(({ known }) => !known.over);
    if (!live.some(({ due }) => due)) return;

    const asked = live.filter(({ due, known }) => due || now >= known.alongAt);
    let probes: Map<number, ChangeProbe | null>;
    try {
      probes = await this.deps.changesOf(repo, new Map(asked.map(({ change, known }) => [change.number, known.seen])));
    } catch (error) {
      const nextAt = now + retryIn(error, now);
      for (const { change, viewed, known } of asked) this.changes.set(keyOf(change), { ...known, headSha: change.headSha, viewed, nextAt, alongAt: nextAt });
      log.error(`consultas periódicas: no se pudo ver si cambió algo en los pull requests de ${repo}`, error);
      return;
    }

    // As it was, so the next look finds the change again.
    const again = ({ change, viewed, known }: Look, error: unknown) => {
      const nextAt = now + FAILED_MS;
      this.changes.set(keyOf(change), { ...known, headSha: change.headSha, viewed, nextAt, alongAt: nextAt });
      log.error(`consultas periódicas: no se pudo avisar lo que cambió en ${keyOf(change)}`, error);
    };
    const moved: Array<Moved & { look: Look }> = [];

    for (const look of asked) {
      const { change, viewed, known } = look;
      const probe = probes.get(change.number);

      if (probe) {
        const decides = await this.looked(look, probe, typicalMs, now).catch((error: unknown) => again(look, error));
        if (decides) moved.push({ look, number: change.number, pushed: known.seen?.sha !== probe.seen.sha });
      } else {
        const nextAt = now + SLOW_MS;
        this.changes.set(keyOf(change), { ...known, headSha: change.headSha, viewed, nextAt, alongAt: nextAt });
        log.info(`consultas periódicas: no se puede leer ${keyOf(change)}`);
      }
    }

    await this.run(repo, moved, false).catch((error: unknown) => moved.forEach(({ look }) => again(look, error)));
  }

  // Returns whether it's to be run.
  private async looked({ change, viewed, known, pushed }: Look, probe: ChangeProbe, typicalMs: number | null, now: number): Promise<boolean> {
    const { repo, number, headSha, checking } = change;
    const { changed, decides, open, seen } = probe;
    const quiet = changed || pushed ? 0 : known.quiet + 1;
    const sameCommit = known.seen?.sha === seen.sha;
    const wasRunning = known.seen?.checks === 'pending' && sameCommit;
    const running = open && seen.checks === 'pending';
    // Something moved beside a check that's stuck: another started.
    const again = changed && stuck({ checksSince: known.checksSince, typicalMs }, now);
    const checksSince = !running ? null : wasRunning && !again ? known.checksSince : ((await this.timesOf(repo, seen.sha))?.pendingSince ?? now);
    const wait = nextLook({ quiet, viewed, checks: seen.checks, checksSince, typicalMs }, now);
    this.changes.set(keyOf(change), { seen, headSha, quiet, checksSince, nextAt: now + wait, alongAt: now + wait / 2, at: now, viewed, over: !open });

    // Someone else's (`checking` says it): the list had its checks running, and they had ended before the first look.
    const others = checking !== undefined;
    const ended = checking === true && !known.at && seen.checks !== 'pending';
    // Over since before the first look too (a restart in between): nothing else would say it.
    const over = !open && !others;
    const delivered = changed || ended || over ? await this.tell(repo, [number], known.at) : false;
    const waited = decides && !others;
    if (waited && delivered) this.deps.measure?.({ kind: 'tick', repo, delivered });
    if (over && !delivered) await this.deps.closed(repo, number);
    const how = { delivered, viewed: viewed === 'page' || viewed === 'list' };
    // ronin's own push is asked for at once: it says nothing of the pace.
    if (!others && known.seen && seen.updatedAt > known.seen.updatedAt) this.measurePull(keyOf(change), repo, seen.updatedAt, how, now, pushed);

    if (wasRunning && (seen.checks === 'success' || seen.checks === 'failure')) {
      const times = await this.timesOf(repo, seen.sha);
      if (!others && times?.endedAt) this.measure(repo, 'checks', times.endedAt, how, now);
      await this.learn(repo, times);
    }

    return waited && !over && !delivered;
  }

  // A pull request of the model that changed, or one someone else opened.
  private measureListed(repo: string, { number, updatedAt, openedAt }: ListMove, own: Set<string>, how: Seen, now: number): void {
    const key = `${repo}#${number}`;
    if (openedAt !== null) {
      if (!own.has(key)) this.measure(repo, 'opened', openedAt, how, now);
    } else if (own.has(key)) this.measurePull(key, repo, updatedAt, how, now);
  }

  private measurePull(key: string, repo: string, at: number, how: Seen, now: number, silent = false): void {
    if (at <= (this.measured.get(key) ?? 0)) return;

    this.measured.set(key, at);
    if (!silent) this.measure(repo, 'pull', at, how, now);
  }

  private measure(repo: string, what: WatchedMove, at: number, how: Seen, now: number): void {
    this.deps.measure?.({ kind: 'seen', repo, what, lateMs: Math.max(0, now - at), ...how });
  }

  private async learn(repo: string, times: CheckTimes | null): Promise<void> {
    if (!times?.startedAt || !times.endedAt) return;

    // One stuck, or run again on an old commit, says nothing of how long they take.
    const took = times.endedAt - times.startedAt;
    if (took <= STUCK_UNKNOWN_MS) await this.deps.learn(repo, took);
  }

  // Only for the pace: without them, it's counted from now.
  private async timesOf(repo: string, sha: string): Promise<CheckTimes | null> {
    try {
      return await this.deps.checkTimes(repo, sha);
    } catch (error) {
      log.error(`consultas periódicas: no se pudo ver desde cuándo corren los checks de ${repo}`, error);
      return null;
    }
  }

  // `since`: when it was last asked for, 0 if never. Returns whether a
  // delivery had already brought it.
  private async tell(repo: string, numbers: number[], since: number): Promise<boolean> {
    const last = this.deps.delivered ? await this.deps.delivered(repo) : null;
    if (last !== null && last.getTime() >= since) return true;

    await this.deps.stale?.(repo);
    this.deps.tell({ type: 'github', repo, numbers });

    return false;
  }

  private async tick(repo: string, delivered: boolean): Promise<void> {
    this.deps.measure?.({ kind: 'tick', repo, delivered });
    if (!delivered) await this.deps.tick(repo);
  }

  // Only what moved, as a webhook would.
  private async run(repo: string, moved: Moved[], delivered: boolean): Promise<void> {
    if (moved.length > MOST_RUNS) return this.tick(repo, delivered);
    if (delivered) return;

    for (const { number, pushed } of moved) await this.deps.moved(repo, number, pushed);
  }
}

// Out of calls: not before they're back. Anything else, in a minute.
export function retryIn(error: unknown, now: number): number {
  if (!(error instanceof IntegrationError) || error.code !== 'rate_limited') return FAILED_MS;

  return Math.max(FAILED_MS, error.resetAt ? error.resetAt.getTime() - now : SLOW_MS);
}
