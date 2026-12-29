import { AsyncLocalStorage } from 'node:async_hooks';

// The order in which this process's calls with one token go to GitHub. Its
// secondary limit isn't about how many calls an hour takes but about how much
// is asked at once and how long GitHub works on it, and nothing says how much
// of it is left. So what a person waits for goes first, a few of what moves
// the work go at a time, and what nobody waits for (reading a repository
// whole) goes one by one, and only while the last minute was calm.
//
// Each process has its own: what another one or an agent's gh spends isn't
// seen here.

export type Lane = 'person' | 'work' | 'background';

// To be tuned with what the log says when the limit is hit (slowest).
export const LANE_LIMITS = {
  // Calls on their way at once: a lane's calls count the ones of the lanes before it.
  person: 20,
  work: 6,
  background: 1,
  // With GitHub working this long in the last minute, the background waits.
  // Its own limit is around 60 s a minute for GraphQL.
  busyMs: 25_000,
  // But never longer than this, or a busy day would leave the lists old.
  longestWaitMs: 2 * 60_000,
};

const WINDOW_MS = 60_000;
const ORDER: Lane[] = ['person', 'work', 'background'];

const current = new AsyncLocalStorage<Lane>();

export const inLane = <T>(lane: Lane, fn: () => T): T => current.run(lane, fn);

// Without anyone saying it, what moves the work.
export const laneNow = (): Lane => current.getStore() ?? 'work';

interface Waiting {
  lane: Lane;
  since: number;
  go: () => void;
}

interface Answered {
  at: number;
  ms: number;
  what: string;
}

export interface Spent {
  what: string;
  calls: number;
  ms: number;
}

export class Lanes {
  private readonly waiting: Waiting[] = [];
  private readonly going: Record<Lane, number> = { person: 0, work: 0, background: 0 };
  private answered: Answered[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly limits = LANE_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  // Runs `call` when its lane's turn comes. `what` names it in slowest().
  async run<T>(what: string, call: () => Promise<T>, lane = laneNow()): Promise<T> {
    await this.turn(lane);

    const start = this.now();
    try {
      return await call();
    } finally {
      this.going[lane] -= 1;
      this.answered.push({ at: this.now(), ms: this.now() - start, what });
      this.next();
    }
  }

  // What took GitHub the longest in the last minute.
  slowest(most = 5): Spent[] {
    const by = new Map<string, Spent>();
    for (const { what, ms } of this.lastMinute()) {
      const spent = by.get(what) ?? { what, calls: 0, ms: 0 };
      by.set(what, { what, calls: spent.calls + 1, ms: spent.ms + ms });
    }

    return [...by.values()].sort((a, b) => b.ms - a.ms).slice(0, most);
  }

  // Nothing on its way, nothing waiting and nothing to remember.
  get idle(): boolean {
    return !this.waiting.length && ORDER.every((lane) => this.going[lane] === 0) && !this.lastMinute().length;
  }

  private turn(lane: Lane): Promise<void> {
    return new Promise((go) => {
      this.waiting.push({ lane, since: this.now(), go });
      this.next();
    });
  }

  private lastMinute(): Answered[] {
    const from = this.now() - WINDOW_MS;
    this.answered = this.answered.filter((a) => a.at > from);

    return this.answered;
  }

  private fits({ lane, since }: Waiting): boolean {
    if (lane === 'person') return this.going.person < this.limits.person;
    if (lane === 'work') return this.going.person + this.going.work < this.limits.work;
    if (this.going.background >= this.limits.background) return false;
    if (this.now() - since >= this.limits.longestWaitMs) return true;

    return this.going.person + this.going.work < this.limits.work && this.busyMs() < this.limits.busyMs;
  }

  private busyMs(): number {
    return this.lastMinute().reduce((ms, a) => ms + a.ms, 0);
  }

  private next(): void {
    for (const lane of ORDER) {
      for (let first = this.first(lane); first && this.fits(first); first = this.first(lane)) {
        this.waiting.splice(this.waiting.indexOf(first), 1);
        this.going[lane] += 1;
        first.go();
      }
    }

    this.lookLater();
  }

  private first(lane: Lane): Waiting | undefined {
    return this.waiting.find((w) => w.lane === lane);
  }

  // The background may be waiting for the minute to calm down, which no
  // answer tells.
  private lookLater(): void {
    if (this.timer || this.going.background >= this.limits.background || !this.first('background')) return;

    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.next();
    }, 1_000);
    this.timer.unref?.();
  }
}

const byKey = new Map<string, Lanes>();

// The lanes of a token. An App's token changes every hour: the ones nobody
// uses any more go.
export function lanesOf(key: string): Lanes {
  const known = byKey.get(key);
  if (known) return known;

  for (const [old, lanes] of byKey) if (lanes.idle) byKey.delete(old);
  const lanes = new Lanes();
  byKey.set(key, lanes);

  return lanes;
}

// A call without what changes from one to the next, to add them up:
// «GET /repos/:repo/pulls/:id».
export const shapeOf = (label: string): string =>
  label
    .replace(/^(\w+) https?:\/\/[^/]+/, '$1 ')
    .replace(/\?.*$/, '')
    .replace(/\/repos\/[^/]+\/[^/]+/, '/repos/:repo')
    .replace(/\/(?:\d+|[0-9a-f]{40})(?=\/|$)/g, '/:id');
