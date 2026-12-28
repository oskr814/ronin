import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// An icon is drawn (AGENTS.md, «Los iconos, dibujados»), never a character
// that looks like one: each font draws it its own way, or doesn't have it.
//
// The arrows of a text (Ajustes → Workspaces, main ← rama) aren't looked at,
// nor what isn't drawn, marked with `// icon: keep` and why in the line before.

const ROOT = resolve(import.meta.dirname, '..', '..');
const PLACES = ['src/apps/dashboard', 'src/apps/portal', 'src/apps/live', 'src/ui'];
const GLYPH = /[▾▴▸▹►▼▲✓✔✕✖✗✎⋯⋮★☆⚠↗]/gu;

// Without its comments, and without the line after a keep.
const written = (text: string) =>
  text
    .replace(/^.*\/\/ icon: keep\b.*\n.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '');

function drawnByHand(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const place of PLACES)
    for (const file of readdirSync(join(ROOT, place), { recursive: true, encoding: 'utf8' })) {
      if (!/\.(tsx?|css)$/.test(file) || /\.test\.|(^|\/)(test-[^/]+|node_modules|dist)(\/|$)/.test(file)) continue;
      const path = join(ROOT, place, file);
      const count = written(readFileSync(path, 'utf8')).match(GLYPH)?.length ?? 0;
      if (count) found[relative(ROOT, path)] = count;
    }

  return found;
}

describe('the icons', () => {
  it('are drawn: no character in their place', () => {
    expect(drawnByHand()).toEqual({});
  });
});
