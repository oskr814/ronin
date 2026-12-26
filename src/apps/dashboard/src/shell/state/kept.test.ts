// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { keepOpen, restoreOpen } from './kept.js';
import { type Item, S } from './store.js';

const ID = 'northwind/shoppingcart#12';

afterEach(() => {
  sessionStorage.clear();
  Object.assign(S, { open: [], pinned: [], extra: {} });
  S.chat.conversation = null;
});

describe('what was open when the page loads again (#1499)', () => {
  it('comes back once: the tabs, the pinned ones and the conversation', () => {
    // Arrange
    S.extra[ID] = { id: ID, title: 'El cupón no suma' } as Item;
    Object.assign(S, { open: [ID], pinned: [ID] });
    S.chat.conversation = 'c1';
    keepOpen();
    Object.assign(S, { open: ['northwind/shoppingcart#30'], pinned: [], extra: {} });
    S.chat.conversation = null;

    // Act
    restoreOpen();
    const back = { open: S.open, pinned: S.pinned, title: S.extra[ID]?.title, conversation: S.chat.conversation };
    S.open = [];
    restoreOpen();

    // Assert
    expect(back).toEqual({ open: [ID], pinned: [ID], title: 'El cupón no suma', conversation: 'c1' });
    expect(S.open).toEqual([]);
  });
});
