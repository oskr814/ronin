import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inLane, LANE_LIMITS, Lanes, shapeOf, type Lane } from './lanes.js';

// What a person waits for goes first, and what nobody waits for, one by one.

let lanes: Lanes;
let started: string[];
let answer: Map<string, () => void>;

// A call that's on its way until answer.get(name)().
const ask = (lane: Lane, name: string) =>
  inLane(lane, () =>
    lanes.run(name, () => {
      started.push(name);
      return new Promise<void>((resolve) => answer.set(name, resolve));
    }),
  );
const settle = () => vi.advanceTimersByTimeAsync(0);
const answered = async (name: string) => {
  answer.get(name)!();
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  lanes = new Lanes({ ...LANE_LIMITS, work: 2 });
  started = [];
  answer = new Map();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the order of the calls to GitHub', () => {
  it('sends the background one by one', async () => {
    void ask('background', 'uno');
    void ask('background', 'dos');
    await settle();
    const first = [...started];

    await answered('uno');

    expect(first).toEqual(['uno']);
    expect(started).toEqual(['uno', 'dos']);
  });

  it('sends what a person asks for even with the other lanes full', async () => {
    void ask('background', 'fondo');
    for (const name of ['a', 'b', 'c']) void ask('work', name);
    await settle();

    void ask('person', 'persona');
    await settle();

    expect(started).toEqual(['fondo', 'a', 'b', 'persona']);
  });

  it('keeps the background waiting after a busy minute, until it calms down', async () => {
    void ask('work', 'pesada');
    await vi.advanceTimersByTimeAsync(LANE_LIMITS.busyMs);
    await answered('pesada');

    void ask('background', 'fondo');
    await vi.advanceTimersByTimeAsync(50_000);
    const busy = [...started];
    await vi.advanceTimersByTimeAsync(11_000);

    expect(busy).toEqual(['pesada']);
    expect(started).toEqual(['pesada', 'fondo']);
  });

  it('never keeps the background waiting for longer than its limit', async () => {
    for (const name of ['a', 'b']) void ask('work', name);
    void ask('background', 'fondo');

    await vi.advanceTimersByTimeAsync(LANE_LIMITS.longestWaitMs + 1_000);

    expect(started).toEqual(['a', 'b', 'fondo']);
  });

  it('gives its place back when a call fails', async () => {
    const failed = inLane('background', () => lanes.run('falla', () => Promise.reject(new Error('502'))));
    await expect(failed).rejects.toThrow('502');

    void ask('background', 'otra');
    await settle();

    expect(started).toEqual(['otra']);
  });

  it('says what took the longest in the last minute', async () => {
    void ask('work', 'lista');
    void ask('person', 'página');
    await settle();
    await answered('página');
    await vi.advanceTimersByTimeAsync(3_000);
    await answered('lista');

    const now = lanes.slowest();
    await vi.advanceTimersByTimeAsync(61_000);

    expect(now).toEqual([
      { what: 'lista', calls: 1, ms: 3_000 },
      { what: 'página', calls: 1, ms: 0 },
    ]);
    expect(lanes.slowest()).toEqual([]);
  });
});

it('names a call without what changes from one to the next', () => {
  expect([
    shapeOf('GET /repos/northwind/shoppingcart/pulls/12/comments?per_page=100'),
    shapeOf('GET https://api.github.com/repos/northwind/shoppingcart/issues?page=2'),
    shapeOf('graphql ChangesList'),
  ]).toEqual(['GET /repos/:repo/pulls/:id/comments', 'GET /repos/:repo/issues', 'graphql ChangesList']);
});
