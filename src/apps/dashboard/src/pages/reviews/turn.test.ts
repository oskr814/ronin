import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';

const done = vi.hoisted(() => [] as string[]);
vi.mock('@apps/dashboard/src/shell/state.js', () => ({ showDoc: (id: string, tab: string) => void done.push(`${tab} ${id}`) }));
vi.mock('@apps/dashboard/src/pages/item/files/commits.js', () => ({ chooseCommit: (id: string, ref: string) => void done.push(`${ref} ${id}`) }));
const { leftText, openAsked, othersAsked } = await import('./turn.js');

const row = (number: number, moved?: string) => ({
  id: `northwind/shoppingcart#${number}`,
  repo: 'northwind/shoppingcart',
  number,
  title: `Cambio ${number}`,
  since: '',
  author: 'beto',
  files: 1,
  ...(moved ? { again: true as const, moved } : {}),
});
const snap = (...asked: ReturnType<typeof row>[]) => ({ reviews: { asked, own: [], repos: [], loads: {} } }) as Pick<Snapshot, 'reviews'>;
const shell = { openItem: (id: string) => void done.push(`abrir ${id}`) };

beforeEach(() => {
  done.length = 0;
});

describe('going from one review to the next', () => {
  it('leaves out the one they are on, and keeps the order', () => {
    const others = othersAsked(snap(row(6), row(11), row(12)), row(11).id);

    expect(others.map((r) => r.number)).toEqual([6, 12]);
  });

  it('says how many are left, and nothing without any or with Reviews off', () => {
    const said = [snap(row(6)), snap(row(6), row(11)), snap(row(6), row(11), row(12)), { reviews: null }].map((s) => leftText(s, row(6).id));

    expect(said).toEqual(['', ' Te queda 1 review.', ' Te quedan 2 reviews.', '']);
  });

  it('opens one asked again on what came since, and a first one on its page', () => {
    openAsked(shell, row(6));
    openAsked(shell, row(11, 'a..b'));

    expect(done).toEqual([
      'abrir northwind/shoppingcart#6',
      'a..b northwind/shoppingcart#11',
      'files northwind/shoppingcart#11',
      'abrir northwind/shoppingcart#11',
    ]);
  });
});
