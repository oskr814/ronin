// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { itemPath } from './paths.js';
import { select } from './navigation.js';
import { S, SNAPSHOT_KEY, queryClient } from './store.js';

describe('a request the chat decided (#1500)', () => {
  it('opens its own page from the card, not an item’s', async () => {
    // Arrange
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal('matchMedia', () => ({ matches: false }));

    // Act
    const path = itemPath('P-12');
    await select('P-12');

    // Assert
    expect(path).toBe('/pedidos/12');
    expect(location.pathname).toBe('/pedidos/12');
    expect([S.page, S.ped.n, S.sel, S.open]).toEqual(['pedido', 12, null, []]);
  });
});

describe('a pull request opened by its number', () => {
  const REPO = 'northwind/shoppingcart';
  const part = (index: number, prNumber: number | null, id?: string) => ({
    index,
    title: `Parte ${index + 1}`,
    prNumber,
    ...(id ? { issue: { id, key: id, url: 'u' } } : {}),
  });
  const work = (id: string, pr: number, slices: object[]) => ({ id, repo: REPO, kind: 'issue', title: 'El total', pr: { number: pr }, slices });

  beforeEach(() => {
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ runs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    Object.assign(S, { sel: null, page: null, open: [], extra: {}, doc: {}, whole: {} });
    queryClient.setQueryData(SNAPSHOT_KEY, {
      items: [
        work(`${REPO}#3`, 13, [part(0, 12, `${REPO}#10`), part(1, 13, `${REPO}#11`)]),
        work('tienda/ENG-7', 21, [part(0, 21, 'tienda/ENG-8'), part(1, null, 'tienda/ENG-9')]),
        work(`${REPO}#30`, 31, [part(0, 31), part(1, null)]),
        work(`${REPO}#40`, 41, [part(0, 41, `${REPO}#42`)]),
      ],
      previews: [],
      repos: [REPO],
    });
  });

  it.each([
    ['the part in progress, its page', 13, `${REPO}#11`, 'pr'],
    ['a part that merged, its page', 12, `${REPO}#10`, 'pr'],
    ['a part in another tracker, its page', 21, 'tienda/ENG-8', 'pr'],
    ['a part without an issue, the pull request’s', 31, `${REPO}#31`, undefined],
    ['the only part, its issue’s', 41, `${REPO}#40`, 'pr'],
  ])('is, for %s', async (_of, pr, page, tab) => {
    await select(`${REPO}#${pr}`, 'pr');

    expect([S.sel, S.doc[page]]).toEqual([page, tab]);
  });

  it('keeps the tab its address asks for', async () => {
    // Arrange
    S.doc[`${REPO}#13`] = 'files';

    // Act
    await select(`${REPO}#13`, 'pr');

    // Assert
    expect(S.doc).toEqual({ [`${REPO}#11`]: 'files' });
  });
});
