import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The loader (AGENTS.md, «El loader»): what spins has a box of its own. A
// span with no display takes no width or height inside a text, and its circle
// is drawn as a sliver.

const ROOT = join(import.meta.dirname, '..', '..');
const SHEETS = ['src/apps/dashboard/public/app.css', 'src/apps/portal/public/portal.css', 'src/apps/live/src/style.css'];
const BOXES = /^(inline-block|block|inline-flex|flex|inline-grid|grid)$/;

// The innermost blocks, those of a media query included, without their comments.
const rulesOf = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, head, body]) => ({
    selectors: head!.split(',').map((selector) => selector.trim()),
    decls: body!.split(';').map((decl) => {
      const colon = decl.indexOf(':');

      return { prop: decl.slice(0, colon).trim(), value: decl.slice(colon + 1).trim() };
    }),
  }));

function spinsWithoutBox(css: string): string[] {
  const rules = rulesOf(css);
  const has = (selector: string, prop: string, value: RegExp) =>
    rules.some((rule) => rule.selectors.includes(selector) && rule.decls.some((decl) => decl.prop === prop && value.test(decl.value)));

  const spinning = rules
    .filter((rule) => rule.decls.some((decl) => /^animation(-name)?$/.test(decl.prop) && /\bspin\b/.test(decl.value)))
    .flatMap((rule) => rule.selectors);

  return spinning.filter((selector) => {
    // An svg has its own size, whatever its display.
    if (/\bsvg$/.test(selector)) return false;

    // `.dot.live` is also a `.dot`: either rule may give it.
    const own = [selector, selector.replace(/(\.[\w-]+)(\.[\w-]+)+$/, '$1')];

    return !own.some((s) => has(s, 'display', BOXES) || has(s, 'position', /^(absolute|fixed)$/));
  });
}

describe('the loader', () => {
  it.each(SHEETS)('has a box of its own wherever it goes: %s', (sheet) => {
    const css = readFileSync(join(ROOT, sheet), 'utf8');

    const found = spinsWithoutBox(css);

    expect(found).toEqual([]);
  });

  it('is caught without one', () => {
    const css = '.dot { width: 8px } .dot.live { animation: spin 1s linear infinite }';

    const found = spinsWithoutBox(css);

    expect(found).toEqual(['.dot.live']);
  });
});
