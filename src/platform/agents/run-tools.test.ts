import { beforeEach, expect, it, vi } from 'vitest';
import type { PreparedTask } from './agent-task-types.js';

const toolsOf = vi.hoisted(() => vi.fn());
vi.mock('../tools/store.js', () => ({ toolsOf }));
vi.mock('./repo-context.js', async (original) => ({ ...(await original<object>()), activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));

const { withTools } = await import('./run-actions.js');

// Which runs reach their repository's tools (#1670).

const actions = { threads: [], triggers: [], allowed: ['github', 'tool', 'git.push'] } as PreparedTask['actions'];

beforeEach(() => {
  toolsOf.mockReset().mockResolvedValue([
    { slug: 'sentry', paused: false },
    { slug: 'jenkins', paused: true },
  ]);
});

it('tells a run the ones it can ask now', async () => {
  const got = await withTools(actions, false);

  expect(got).toEqual({ actions, toolNames: ['sentry'] });
});

it("gives none to a run on someone else's code, nor asks which there are", async () => {
  const got = await withTools(actions, true);

  expect([got.actions!.allowed, got.toolNames]).toEqual([['github', 'git.push'], []]);
  expect(toolsOf).not.toHaveBeenCalled();
});

it('leaves the action out with none connected, or when they cannot be read', async () => {
  toolsOf.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('sin base'));

  const [none, broken] = [await withTools(actions, false), await withTools(actions, false)];

  expect([none.actions!.allowed, broken.actions!.allowed]).toEqual([
    ['github', 'git.push'],
    ['github', 'git.push'],
  ]);
});
