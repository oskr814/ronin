// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { Item } from '@apps/dashboard/src/pages/item/Item.js';
import type { Doc } from '@apps/dashboard/src/pages/item/model.js';
import { detail, doc, headAction, item, itemRead } from '@apps/dashboard/src/pages/item/test-view.js';
import { standingOf, type Reviewer } from './review-card.js';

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

function show(over: Partial<Doc>, actions = [headAction('ask-again')]) {
  const pr = doc({ number: 42, author: 'ana-dev', baseRefName: 'main', headRefName: 'ronin/41/telefono', ...over });
  const read = itemRead({ doc: 'pr', item: { pr: { ...item().pr!, checks } }, detail: detail({ pr, actions }) });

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
    expect(rows).toEqual([expect.stringContaining('luisCambios solicitados'), expect.stringContaining('carlaAprobó'), 'testpasó', 'lintpasó']);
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

describe('standingOf', () => {
  const of = (over: Partial<Doc>, given: Parameters<typeof standingOf>[1] = checks, who = { me: 'ana-dev', approves: false }) =>
    standingOf(doc(over), given, who).text;

  it('says what holds it back first', () => {
    expect(of({ mergeable: 'CONFLICTING', baseRefName: 'main', reviewers: changes })).toBe('Conflictos con main');
    expect(of({ reviewers: changes }, [{ outcome: 'failed' }])).toBe('Cambios solicitados');
    expect(of({ reviewDecision: 'APPROVED' }, [{ outcome: 'failed' }])).toBe('Un check falla');
    expect(of({ reviewDecision: 'APPROVED' }, [{ outcome: 'pending' }])).toBe('Aprobado, faltan los checks');
    expect(of({ reviewDecision: 'APPROVED' })).toBe('Aprobado');
  });

  it('says whose review it waits for: theirs, whoever was asked, or anyone else', () => {
    const waiting: Reviewer[] = [{ name: 'luis', state: 'waiting' }];

    expect(of({ reviewDecision: 'CHANGES_REQUESTED', reviewers: waiting })).toBe('Esperando review de luis');
    expect(of({ reviewers: waiting }, checks, { me: 'Luis', approves: true })).toBe('Pendiente tu review');
    expect(of({}, checks, { me: 'eva', approves: true })).toBe('Pendiente tu review');
    expect(of({ reviewDecision: 'REVIEW_REQUIRED' })).toBe('Falta la review de otra persona');
  });
});
