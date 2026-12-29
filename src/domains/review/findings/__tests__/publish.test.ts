import { describe, expect, it } from 'vitest';
import { commentOf, publishedIn, renderPublished, toPublish } from '../publish.js';
import type { StoredFinding } from '../types.js';

// What a published finding says and where it goes: always the same text,
// from what's kept, on lines the diff has.

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const finding = (over: Partial<StoredFinding> = {}): StoredFinding => ({
  id: id(1),
  repo: 'northwind/shoppingcart',
  pr: 27,
  path: 'src/coupons.ts',
  side: 'new',
  lineFrom: 14,
  lineTo: 14,
  snippet: null,
  lineText: '  return coupon.expires !== null;',
  kind: 'bug',
  title: 'Un cupón vencido se aplica igual',
  text: 'Solo se mira que tenga fecha.',
  severity: 'critical',
  confidence: 'high',
  fix: 'comparar con la fecha actual.',
  fixCode: 'return coupon.expires > now;',
  status: 'open',
  origin: 'reading',
  foundSha: 'aaa',
  seenSha: 'aaa',
  fixedSha: null,
  resolvedBy: null,
  resolvedAt: null,
  createdAt: '2026-12-29T10:00:00Z',
  updatedAt: '2026-12-29T10:00:00Z',
  talked: false,
  publishedAt: null,
  publishedBy: null,
  publishedUrl: null,
  ...over,
});

describe('the text of a published finding', () => {
  it('says the gravity and the title, what it is, why, what is suggested and a folded prompt', () => {
    // Act
    const body = renderPublished(finding());

    // Assert
    expect(body.split('<details>')[0]).toBe(
      [
        `<!-- ronin:finding v=3 id=${id(1)} kind=bug -->`,
        '### 🔴 Un cupón vencido se aplica igual',
        '**Error · Severidad alta**',
        'Solo se mira que tenga fecha.',
        '**Sugerencia:** comparar con la fecha actual.',
        '```ts\nreturn coupon.expires > now;\n```',
        '',
      ].join('\n\n'),
    );
    expect(body).toContain('<summary>Prompt para agentes de IA</summary>');
    expect(body).toContain('en `src/coupons.ts` (línea 14)');
    expect(body).not.toContain('```suggestion');
  });

  it('leaves out what it has not, tells how to close a decision and notifies nobody', () => {
    // Act
    const body = renderPublished(finding({ kind: 'decision', severity: null, fix: null, fixCode: null, text: 'Lo pidió @ana-dev.' }));

    // Assert
    expect(body).toContain('### Un cupón vencido');
    expect(body).toContain('**Decisión**');
    expect(body).toContain('**Si es intencional:** resuelve el hilo.');
    expect(body).not.toContain('Sugerencia');
    expect(body).not.toContain('@ana-dev');
  });

  it('is known again by its mark', () => {
    expect(publishedIn([renderPublished(finding()), 'Un comentario cualquiera'])).toEqual(new Set([id(1)]));
  });
});

describe('where it goes', () => {
  const inDiff = (lines: number[]) => (_: string, __: string, line: number) => (lines.includes(line) ? 'x' : null);

  it('takes its range when the diff has all of it, and only its first line when it does not', () => {
    // Arrange
    const range = finding({ lineFrom: 3, lineTo: 5 });

    // Act
    const whole = commentOf(range, inDiff([3, 4, 5]));
    const cut = commentOf(range, inDiff([3, 5]));

    // Assert
    expect(whole.lines).toEqual({ side: 'head', startLine: 3, line: 5 });
    expect(cut.lines).toEqual({ side: 'head', line: 3 });
  });

  it('goes on the base for a removed line', () => {
    expect(commentOf(finding({ side: 'old' }), inDiff([14])).lines).toEqual({ side: 'base', line: 14 });
  });
});

describe('which ones go out', () => {
  const all = [
    finding({ id: id(1), severity: 'minor' }),
    finding({ id: id(2), severity: 'critical' }),
    finding({ id: id(3), status: 'stale' }),
    finding({ id: id(4), publishedAt: '2026-12-29T11:00:00Z' }),
    finding({ id: id(5) }),
    finding({ id: id(6), status: 'resolved' }),
    finding({ id: id(7), kind: 'covered' }),
  ];

  it('are the open ones not there yet, the gravest first, and says how many it left out', () => {
    // Act: the fifth has its mark on the change, though it isn't kept here.
    const plan = toPublish(all, new Set([id(5)]));

    // Assert
    expect({ ...plan, send: plan.send.map((f) => f.id) }).toEqual({ send: [id(2), id(1)], stale: 1, already: 2 });
  });

  it('are only the ones asked for', () => {
    const plan = toPublish(all, new Set(), new Set([id(1), id(6)]));

    expect({ ...plan, send: plan.send.map((f) => f.id) }).toEqual({ send: [id(1)], stale: 0, already: 0 });
  });
});
