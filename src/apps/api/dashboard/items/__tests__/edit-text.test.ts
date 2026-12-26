import { describe, expect, it } from 'vitest';
import { refusedEdit } from '../edit-text.js';

// A description the chat writes again keeps the images it had, and gets none of another site.
describe('refusedEdit', () => {
  const badge = '![estado](https://badge.example/a.svg)';

  it('leaves the images the description had', () => {
    expect(refusedEdit(badge, { body: `${badge}\n\nMás texto` })).toBeNull();
  });

  it('says why a new one of another site does not go', () => {
    expect(refusedEdit(badge, { body: `${badge} ![x](https://evil.example/a)` })).toMatch(/^No se cambió: .*evil\.example/);
  });
});
