import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// An icon is drawn (AGENTS.md, «Los iconos, dibujados»), never a character
// that looks like one: each font draws it its own way, or doesn't have it.
// The files that had some before the rule are in icons-baseline.json, each
// with how many: none may grow, and each leaves the list once it has none.
//
// The arrows of a text (Ajustes → Workspaces, main ← rama) aren't looked at,
// nor what isn't drawn, marked with `// icon: keep` and why in the line before.

const ROOT = resolve(import.meta.dirname, '..', '..');
const BASELINE = JSON.parse(readFileSync(join(import.meta.dirname, 'icons-baseline.json'), 'utf8')) as Record<string, number>;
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
  const found = drawnByHand();

  it('are drawn: no new character in their place', () => {
    const more = Object.entries(found).filter(([file, count]) => count > (BASELINE[file] ?? 0));

    expect(more).toEqual([]);
  });

  it('leave the list, or lower their count, once they are drawn', () => {
    const fewer = Object.entries(BASELINE).filter(([file, count]) => (found[file] ?? 0) < count);

    expect(fewer).toEqual([]);
  });

  it('no longer open a menu with ▾', () => {
    const menus = Object.keys(found).filter((file) => file.endsWith('.tsx') && /[▾▴]/.test(written(readFileSync(join(ROOT, file), 'utf8'))));

    expect(menus).toEqual([]);
  });
});
