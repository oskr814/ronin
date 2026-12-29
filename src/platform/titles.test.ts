import { describe, expect, it } from 'vitest';
import { ACTIONS } from './actions/catalog.js';
import { shortTitle, TITLE_MAX } from './titles.js';

describe('the length of a title', () => {
  it('leaves one that fits, and cuts a longer one', () => {
    expect(shortTitle('a'.repeat(TITLE_MAX))).toBe('a'.repeat(TITLE_MAX));
    expect(shortTitle('a'.repeat(TITLE_MAX + 1))).toBe(`${'a'.repeat(TITLE_MAX - 1)}…`);
  });

  it.each(['pr.create', 'issue.create'] as const)('%s refuses a longer one, and says so', (action) => {
    // Arrange
    const { input } = ACTIONS[action];

    // Act
    const fits = input.safeParse({ title: 'a'.repeat(TITLE_MAX), body: 'Texto' });
    const long = input.safeParse({ title: 'a'.repeat(TITLE_MAX + 1), body: 'Texto' });

    // Assert
    expect(fits.success).toBe(true);
    expect(long.error?.issues[0]?.message).toContain('pasa de 80 caracteres');
  });
});
