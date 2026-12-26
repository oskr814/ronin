// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { itemPath } from './explorations.js';
import { select } from './navigation.js';
import { S } from './store.js';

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
