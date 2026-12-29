// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { Item } from '@apps/dashboard/src/pages/item/Item.js';
import type { Doc } from '@apps/dashboard/src/pages/item/model.js';
import { detail, doc, headAction, item, itemRead } from '@apps/dashboard/src/pages/item/test-view.js';
import { commitsSince } from '@apps/dashboard/src/pages/item/files/commits.js';
import { checksOf, standingOf, type Reviewer } from './review-card.js';

const posted: unknown[] = [];

beforeEach(() => {
  posted.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && String(url).endsWith('/decision')) posted.push(JSON.parse(String(init.body)));

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const checks = [
  { name: 'test', outcome: 'passed' as const },
  { name: 'lint', outcome: 'passed' as const },
];
const changes: Reviewer[] = [
  { name: 'luis', state: 'changes' },
  { name: 'carla', state: 'approved' },
];

function show(over: Partial<Doc>, actions = [headAction('ask-again')], ran: Array<{ name: string; outcome: 'passed' | 'pending' | 'failed' }> = checks) {
  const pr = doc({ number: 42, author: 'ana-dev', baseRefName: 'main', headRefName: 'ronin/41/telefono', ...over });
  const read = itemRead({ doc: 'pr', item: { pr: { ...item().pr!, checks: ran } }, detail: detail({ pr, actions }) });

  return showPage(<Item id={read.id} />, { shell: testShell(), snap: read.snap, data: read.data });
}

describe("the card of a pull request's review", () => {
  it('tells its checks and its reviewers, and names each one when opened', () => {
    // Arrange
    show({ reviewDecision: 'CHANGES_REQUESTED', reviewers: changes });
    const card = screen.getByRole('region', { name: 'Estado de la review' });
    const closed = card.textContent;

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Ver los checks y los revisores' }));
    const rows = [...card.querySelectorAll('li')].map((li) => li.textContent);

    // Assert
    expect(closed).toContain('Cambios solicitados');
    expect(closed).toContain('Checks 2/2');
    expect(closed).toContain('luis solicitó cambios');
    expect(rows).toEqual([expect.stringContaining('luisCambios solicitados'), expect.stringContaining('carlaAprobó'), 'testPasó', 'lintPasó']);
  });

  it('says the rules of the base still hold it, from the list', () => {
    const pr = doc({ number: 42, baseRefName: 'main', reviewDecision: 'APPROVED' });
    const read = itemRead({ doc: 'pr', item: { pr: { ...item().pr!, number: 42, checks, held: 'behind' } }, detail: detail({ pr, actions: [] }) });

    showPage(<Item id={read.id} />, { shell: testShell(), snap: read.snap, data: read.data });

    expect(screen.getByRole('region', { name: 'Estado de la review' }).textContent).toContain('Aprobado, falta poner la rama al día con main');
  });

  it('with many checks lists what is left to look at, and folds the ones that passed', () => {
    // Arrange
    const many = Array.from({ length: 12 }, (_, i) => ({
      name: `paso ${i}`,
      outcome: i === 7 ? ('failed' as const) : i === 3 ? ('pending' as const) : ('passed' as const),
    }));
    const { container } = show({}, [], many);
    const rows = () => [...container.querySelectorAll('.rv-list li')].map((li) => li.textContent);

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Ver los checks y los revisores' }));
    const folded = rows();
    fireEvent.click(screen.getByRole('button', { name: '10 checks pasaron' }));

    // Assert
    expect(folded).toEqual(['paso 7Falló', 'paso 3Corriendo', '10 checks pasaron']);
    expect(rows()).toHaveLength(13);
  });

  it('says how long each review has been waited for', () => {
    const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
    const waiting: Reviewer[] = [
      { name: 'luis', state: 'waiting', since: hours(50) },
      { name: 'carla', state: 'waiting', since: hours(3) },
      { name: 'eva', state: 'waiting' },
    ];
    const { container } = show({ reviewers: waiting }, []);

    fireEvent.click(screen.getByRole('button', { name: 'Ver los checks y los revisores' }));

    expect(container.querySelector('.rv-top time')?.textContent).toBe('hace 2d');
    expect([...container.querySelectorAll('.rv-list li')].slice(0, 3).map((li) => li.querySelector('.m')?.textContent)).toEqual([
      'Pendientehace 2d',
      'Pendientehace 3h',
      'Pendiente',
    ]);
  });

  it('asks again whoever asked for changes, in one click', async () => {
    show({ reviewDecision: 'CHANGES_REQUESTED', reviewers: changes });

    fireEvent.click(screen.getByRole('button', { name: 'Volver a pedir review' }));

    await waitFor(() => expect(posted).toEqual([{ decision: 'ask-again' }]));
  });

  it('has no button when the list does not offer it, and leaves the head who opened it and its branches', () => {
    const { container } = show({ reviewers: [{ name: 'luis', state: 'waiting' }] }, []);

    expect(screen.queryByRole('button', { name: 'Volver a pedir review' })).toBeNull();
    expect(container.querySelector('.head .state')!.textContent).toContain('ana-dev lo abrió');
    expect(container.querySelector('.head .state')!.textContent).not.toContain('checks');
  });
});

describe('the commits since a review', () => {
  const view = { commits: ['a1', 'b2', 'c3'].map((sha) => ({ sha, subject: '', author: '', date: '' })), unsent: [], more: false };

  it('counts the ones after it, none without it or before they are read', () => {
    expect([commitsSince(view, 'a1'), commitsSince(view, 'c3'), commitsSince(view, 'zz'), commitsSince(undefined, 'a1')]).toEqual([2, 0, 0, 0]);
  });
});

describe('standingOf', () => {
  const of = (
    over: Partial<Doc>,
    given: Parameters<typeof standingOf>[1] = checks,
    who: Parameters<typeof standingOf>[2] = { me: 'ana-dev', approves: false },
    held?: Parameters<typeof standingOf>[3],
  ) => standingOf(doc(over), given, who, held).text;

  it('is their turn when it waits for a team they are in', () => {
    const reviewers: Reviewer[] = [{ name: 'pagos', state: 'waiting', team: true }];

    expect(of({ reviewers })).toBe('Esperando review de pagos');
    expect(of({ reviewers }, checks, { me: 'ana-dev', approves: false, team: true })).toBe('Pendiente tu review');
  });

  it('says what holds it back first', () => {
    expect(of({ mergeable: 'CONFLICTING', baseRefName: 'main', reviewers: changes })).toBe('Conflictos con main');
    expect(of({ reviewers: changes }, [{ outcome: 'failed' }])).toBe('Cambios solicitados');
    expect(of({ reviewDecision: 'APPROVED' }, [{ outcome: 'failed' }])).toBe('Un check falla');
    expect(of({ reviewDecision: 'APPROVED' }, [{ outcome: 'pending' }])).toBe('Aprobado, faltan los checks');
    expect(of({ reviewDecision: 'APPROVED' })).toBe('Aprobado');
  });

  it('says what still holds an approved one, and the conversations when there are', () => {
    const thread = (isResolved: boolean) => ({ path: 'a.ts', line: 1, isResolved, isOutdated: false, url: '', comments: [] });
    const approved = { reviewDecision: 'APPROVED', baseRefName: 'main' } as const;
    const held = (over: Partial<Doc>, hold: 'rules' | 'behind') => of({ ...approved, ...over }, checks, undefined, hold);

    expect(held({}, 'rules')).toBe('Aprobado, pero las reglas de main todavía no dejan mergearlo');
    expect(held({ threads: [thread(false), thread(true)] }, 'rules')).toBe('Aprobado, con 1 conversación sin resolver');
    expect(held({}, 'behind')).toBe('Aprobado, falta poner la rama al día con main');
    expect(of(approved, [{ outcome: 'pending' }], undefined, 'rules')).toBe('Aprobado, faltan los checks');
  });

  it('says whose review it waits for: theirs, whoever was asked, or anyone else', () => {
    const waiting: Reviewer[] = [{ name: 'luis', state: 'waiting' }];

    expect(of({ reviewDecision: 'CHANGES_REQUESTED', reviewers: waiting })).toBe('Esperando review de luis');
    expect(of({ reviewers: waiting }, checks, { me: 'Luis', approves: true })).toBe('Pendiente tu review');
    expect(of({}, checks, { me: 'eva', approves: true })).toBe('Pendiente tu review');
    expect(of({ reviewDecision: 'REVIEW_REQUIRED' })).toBe('Falta la review de otra persona');
  });
});

describe('checksOf', () => {
  const of = (failed: number, pending: number, passed: number) =>
    checksOf([
      ...Array.from({ length: passed }, () => ({ outcome: 'passed' as const })),
      ...Array.from({ length: pending }, () => ({ outcome: 'pending' as const })),
      ...Array.from({ length: failed }, () => ({ outcome: 'failed' as const })),
    ]);

  it('gives each check its mark while they fit, and one stretch per outcome when they do not', () => {
    expect(of(1, 0, 3).bar.map((m) => m.tone)).toEqual(['crit', 'ok', 'ok', 'ok']);
    expect(of(1, 2, 11).bar).toEqual([
      { tone: 'crit', size: 1 },
      { tone: 'warn', size: 2 },
      { tone: 'ok', size: 11 },
    ]);
  });

  it('says how many passed, with the worst of them', () => {
    expect([of(1, 2, 11).label, of(1, 2, 11).worst]).toEqual(['Checks 11/14', 'failed']);
    expect(of(0, 1, 1).worst).toBe('pending');
    expect(of(0, 0, 4).folded).toHaveLength(0);
    expect(of(0, 0, 5).folded).toHaveLength(5);
  });
});
