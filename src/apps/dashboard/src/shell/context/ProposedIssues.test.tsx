// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProposedIssueView } from '@apps/dashboard/src/lib/brief.js';
import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { BriefOffer } from './BriefOffer.js';
import { ProposedIssues, titleOf } from './ProposedIssues.js';

// The issues a brief proposes (#961), and the brief where it's offered. Invented data.

const ANA = 'ana-dev';
const proposal = (id: string, more: Partial<ProposedIssueView> = {}): ProposedIssueView => ({
  id,
  repo: 'northwind/shoppingcart',
  title: `Issue ${id}`,
  body: '## Qué pasa\n\nEl cobro de 0 se rechaza.',
  reason: '212 veces desde ayer',
  status: 'open',
  at: '2026-12-16T14:00:00Z',
  canDecide: true,
  ...more,
});
const card = (proposals: ProposedIssueView[]) => ({ id: 'c1', action: 'propose-issues', proposals }) as unknown as ChatActionView;
const SNAP = { me: ANA, repos: ['northwind/shoppingcart'], items: [], access: { admin: true, repos: [] } } as never;

const sent: Array<{ method: string; path: string; body: unknown }> = [];
let answer: unknown;
beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      sent.push({ method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(String(init.body)) : null });

      return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

describe('the issues a brief proposes', () => {
  it('creates the marked ones and discards the rest', async () => {
    // Arrange
    answer = { proposals: [] };
    showPage(<ProposedIssues card={card([proposal('a'), proposal('b')])} me={ANA} />, { snap: SNAP });

    // Act
    fireEvent.click(screen.getByRole('checkbox', { name: 'Issue b' }));
    const hint = screen.queryByText('Lo que queda sin marcar se descarta.');
    fireEvent.click(screen.getByRole('button', { name: 'Crear 1 issue' }));
    await waitFor(() => expect(sent).not.toHaveLength(0));

    // Assert
    expect(hint).not.toBeNull();
    expect(sent[0]).toEqual({ method: 'POST', path: '/api/brief/proposals', body: { create: ['a'], discard: ['b'] } });
  });

  it('says why one could not be created, and can be read whole', async () => {
    // Arrange
    answer = { proposals: [], error: 'No se pudo crear «Issue a»: GitHub no responde.' };
    const { container } = showPage(<ProposedIssues card={card([proposal('a')])} me={ANA} />, { snap: SNAP });

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Ver el issue completo' }));
    const whole = container.querySelector('.whole')?.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Crear 1 issue' }));
    const said = await screen.findByRole('alert');

    // Assert
    expect(whole).toContain('El cobro de 0 se rechaza.');
    expect(said.textContent).toBe('No se pudo crear «Issue a»: GitHub no responde.');
  });

  it('says how they ended, and who decided when it was somebody else', () => {
    // Arrange
    const issue = { id: 'northwind/shoppingcart#41', ref: '#41', url: 'https://github.com/x' };
    const created = proposal('a', { status: 'created', by: 'luis-dev', issue, canDecide: false });
    const discarded = proposal('b', { status: 'discarded', by: ANA, canDecide: false });

    // Act
    showPage(<ProposedIssues card={card([created, discarded])} me={ANA} />, { snap: SNAP });
    const titles = [
      titleOf([created, { ...created, id: 'c' }], ANA),
      titleOf([created, discarded], ANA),
      titleOf([discarded], ANA),
      titleOf([proposal('a'), proposal('b')], ANA),
    ];

    // Assert
    expect(titles).toEqual(['2 issues creados por luis-dev', '1 issue creado, 1 descartado', '1 issue descartado', '2 issues propuestos']);
    expect(screen.getByRole('link', { name: 'Seguir en #41' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Crear/ })).toBeNull();
  });
});

describe('the brief where the chat starts', () => {
  const OFF = { can: true, enabled: false, dismissed: false, at: '08:00', next: '2026-12-16', conversation: null, today: false, unread: false, open: [] };

  it('is turned on at the hour chosen', async () => {
    // Arrange
    answer = OFF;
    showPage(<BriefOffer />, { snap: SNAP });

    // Act
    fireEvent.change(await screen.findByLabelText('Hora del resumen'), { target: { value: '07:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Activar' }));
    await waitFor(() => expect(sent.some((s) => s.method === 'PATCH')).toBe(true));

    // Assert
    expect(sent.find((s) => s.method === 'PATCH')).toMatchObject({ path: '/api/brief', body: { enabled: true, at: '07:30' } });
  });

  it('is not offered to who cannot have one, already has it or said not now', async () => {
    // Arrange
    const shown: number[] = [];

    // Act
    for (const view of [{ can: false }, { enabled: true }, { dismissed: true }]) {
      answer = { ...OFF, ...view };
      const before = sent.length;
      showPage(<BriefOffer />, { snap: SNAP });
      await waitFor(() => expect(sent.length).toBeGreaterThan(before));
      await new Promise((resolve) => setTimeout(resolve, 20));
      shown.push(screen.queryAllByText('Un resumen cada mañana').length);
      cleanup();
      resetShell();
    }

    // Assert
    expect(shown).toEqual([0, 0, 0]);
  });
});
