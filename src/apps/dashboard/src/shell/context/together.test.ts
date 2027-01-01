import { describe, expect, it } from 'vitest';
import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { wordsOf } from '@apps/dashboard/src/lib/words.js';
import { doneWord, foldOf, rowsOf, summaryOf, titleOf, whyOf } from './together-says.js';
import { gather } from './together.js';

// The cards one message left on several items, as one (#1673).

const words = wordsOf(undefined);
let next = 0;
const card = (action: string, n: number, more: Partial<ChatActionView> = {}): ChatActionView => ({
  id: `c${++next}`,
  action: action as ChatActionView['action'],
  status: 'done',
  title: `${action} #${n}`,
  button: 'Hacer',
  notes: [],
  askedBy: 'ana-dev',
  canConfirm: false,
  at: '2026-12-01T15:00:00Z',
  after: 1,
  on: `northwind/shoppingcart#${n}`,
  ...more,
});
const theirs = (n: number, author = 'luis-qa') => card('merge', n, { status: 'pending', theirs: { author, ref: `#${n}` } });
const pair = (first: string, second: string) => [card(first, 1), card(first, 2), card(second, 1), card(second, 2)];
const shape = (groups: ChatActionView[][]) => groups.map((group) => group.map((c) => c.title));

describe('gather', () => {
  it('joins an action on several items, and two actions on the same ones, asked in any order', () => {
    // Act
    const groups = gather([card('approve', 1), card('auto-merge-on', 1), card('approve', 2), card('auto-merge-on', 2)]);

    // Assert
    expect(shape(groups)).toEqual([['approve #1', 'approve #2', 'auto-merge-on #1', 'auto-merge-on #2']]);
  });

  it('keeps apart two actions on different ones, and a card of a single item', () => {
    // Act
    const groups = gather([card('approve', 1), card('approve', 2), card('close-pr', 2), card('close-pr', 3), card('assign', 9)]);

    // Assert
    expect(shape(groups)).toEqual([['approve #1', 'approve #2'], ['close-pr #2', 'close-pr #3'], ['assign #9']]);
  });

  it('keeps what waits for a confirmation out of what is done already', () => {
    // Act
    const groups = gather([card('merge', 1), card('merge', 2), theirs(3), theirs(4)]);

    // Assert
    expect(shape(groups)).toEqual([
      ['merge #1', 'merge #2'],
      ['merge #3', 'merge #4'],
    ]);
  });

  it('leaves alone what asks for something, what is held and several of one item', () => {
    // Arrange
    const cards = [
      card('preview-vars', 1, { fields: ['API_TOKEN'] }),
      card('preview-vars', 2, { fields: ['API_TOKEN'] }),
      card('reply-comment', 1, { status: 'held' }),
      card('reply-comment', 2, { status: 'held' }),
      card('merge', 5),
      card('merge', 5),
    ];

    // Act
    const groups = gather(cards);

    // Assert
    expect(groups.map((group) => group.length)).toEqual([1, 1, 1, 1, 1, 1]);
  });
});

describe('what the card says', () => {
  it('names the actions and how many', () => {
    // Act
    const said = [
      titleOf([card('approve', 1)], 6, words),
      titleOf([card('auto-merge-on', 1)], 6, words),
      titleOf(pair('approve', 'auto-merge-on'), 2, words),
      titleOf(pair('approve', 'merge'), 2, words),
      titleOf([card('close-issue', 1)], 14, words),
      titleOf([theirs(1), theirs(2, 'ana-qa')], 2, words),
    ];

    // Assert
    expect(said).toEqual([
      'Aprobar 6 pull requests',
      'Activar el auto-merge de 6 pull requests',
      'Aprobar y activar el auto-merge en 2 pull requests',
      'Aprobar y mergear 2 pull requests',
      'Cerrar 14 issues',
      'Mergear 2 pull requests de otras personas',
    ]);
  });

  it('agrees with the word of the integration', () => {
    // Arrange
    const hers = { ...words, issue: { ...words.issue, a: 'una incidencia', many: 'incidencias' } };
    const cards = [card('close-issue', 1), card('close-issue', 2), card('close-issue', 3, { status: 'failed' })];
    const rows = rowsOf(cards);

    // Act
    const said = [doneWord(cards, 1, hers), summaryOf(rows, cards, hers), foldOf(rows.slice(0, 2), 3, cards, hers)];

    // Assert
    expect(said).toEqual(['cerrada', '2 cerradas, 1 sin hacer', 'las 2 cerradas']);
  });

  it('says of two actions which one was done when the other failed', () => {
    // Arrange
    const cards = pair('approve', 'auto-merge-on');
    cards[3] = { ...cards[3]!, status: 'failed', outcome: 'El repositorio no lo permite.' };

    // Act
    const rows = rowsOf(cards);

    // Assert
    expect(rows.map((row) => row.state)).toEqual(['done', 'failed']);
    expect(whyOf(rows[1]!, cards, words)).toBe('Aprobado. El repositorio no lo permite.');
    expect(summaryOf(rows, cards, words)).toBe('1 listo, 1 sin hacer');
  });

  it('counts one tried again as it ended the last time, in its place', () => {
    // Arrange
    const cards = [card('approve', 1, { status: 'failed' }), card('approve', 2), card('approve', 1)];

    // Act
    const rows = rowsOf(cards);

    // Assert
    expect(rows.map((row) => [row.target, row.state, row.cards.length])).toEqual([
      ['northwind/shoppingcart#1', 'done', 1],
      ['northwind/shoppingcart#2', 'done', 1],
    ]);
  });
});
