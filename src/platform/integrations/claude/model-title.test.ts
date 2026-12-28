import { describe, expect, it } from 'vitest';
import { claudeModelTitle, versionedName } from './model-title.js';

describe('claudeModelTitle', () => {
  it.each([
    ['claude-opus-5-6', 'Opus 5.6'],
    ['claude-opus-5-6[1m]', 'Opus 5.6'],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ['claude-sonnet-9', 'Sonnet 9'],
    ['claude-sonnet-4-20250514', 'Sonnet 4'],
  ])('reads %s as %s', (id, title) => {
    expect(claudeModelTitle(id)).toBe(title);
  });

  it.each(['opus', 'northwind/large', 'claude-opus-demo'])('leaves %s as it is', (id) => {
    expect(claudeModelTitle(id)).toBe(id);
  });
});

describe('versionedName', () => {
  it('adds the version to a name without it, and only then', () => {
    expect(versionedName('Opus', 'claude-opus-5-6')).toBe('Opus 5.6');
    expect(versionedName('Opus (1M context)', 'claude-opus-5-6[1m]')).toBe('Opus 5.6 (1M context)');
    expect(versionedName('Opus 5.6', 'claude-opus-5-6')).toBe('Opus 5.6');
  });

  it("leaves the name when the model isn't known or is another", () => {
    expect(versionedName('Opus', undefined)).toBe('Opus');
    expect(versionedName('Opus', 'claude-opus-demo')).toBe('Opus');
    expect(versionedName('Default', 'claude-opus-5-6')).toBe('Default');
  });
});
