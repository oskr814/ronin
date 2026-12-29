// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import type { Reviews as ReviewsData } from './model.js';
import { Reviews } from './Reviews.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const REPO = 'northwind/shoppingcart';
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const row = (number: number, title: string, days: number) => ({ id: `${REPO}#${number}`, repo: REPO, number, title, since: ago(days) });

const REVIEWS: ReviewsData = {
  asked: [
    { ...row(11, 'Avisar cuando queda poco stock', 2), author: 'carla', files: 4, again: true },
    { ...row(12, 'Imprimir el recibo', 0.1), author: 'luis', files: 1 },
  ],
  own: [
    { ...row(10, 'Aplicar cupones', 3), state: 'changes', who: ['luis', 'sofia'] },
    { ...row(9, 'Validar totales', 1), state: 'waiting', who: ['carla'], team: true },
    { ...row(8, 'Guardar el carrito', 1), state: 'approved', who: ['luis'] },
    { ...row(5, 'Quitar un producto', 1), state: 'held', who: ['luis'], hold: 'rules' },
    { ...row(6, 'Cambiar la moneda', 1), state: 'stale', who: ['luis'] },
    { ...row(7, 'Sumar el envío', 0.1), state: 'unasked', who: [] },
  ],
  repos: [{ repo: REPO, fresh: 2, day: 1, old: 3, unasked: 2, drafts: 1, busiest: { name: 'luis', count: 4 }, people: [] }],
  loads: {},
  overloaded: { name: 'luis', count: 4, oldest: `${REPO}#6` },
};

const show = (reviews: ReviewsData, me = 'ana', repos = [REPO]) =>
  showPage(<Reviews />, { snap: { me, access: { admin: true, repos: [] }, repos, items: [], previews: [], reviews } as unknown as Snapshot });

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(() => {
  cleanup();
  resetShell();
  vi.useRealTimers();
});

describe('Reviews', () => {
  it('lists the ones asked of the person, and opens one', () => {
    const { container, shell } = show(REVIEWS);

    fireEvent.click(screen.getByText('Avisar cuando queda poco stock'));

    expect(container.querySelector('.lead')?.textContent).toBe('2 esperan tu review. 1 lleva más de un día.');
    expect(container.querySelector('.arow .s')?.textContent).toContain('#11 de carla · te la volvió a pedir · 4 archivos');
    expect(shell.openItem).toHaveBeenCalledWith(`${REPO}#11`);
  });

  it('says which repo each is of when there are several', () => {
    const { container } = show(REVIEWS, 'ana', [REPO, 'northwind/recetas']);

    expect(container.querySelector('.arow .s')?.textContent).toContain('#11 en shoppingcart de carla');
  });

  it('leaves out the repos with nothing waiting past the first ones', () => {
    const idle = Array.from({ length: 9 }, (_, i) => ({ repo: `northwind/r${i}`, fresh: 0, day: 0, old: 0, unasked: 0, drafts: 0, people: [] }));

    const { container } = show({ ...REVIEWS, repos: [...idle, ...REVIEWS.repos] });

    const shown = [...container.querySelectorAll('.rr-row:not(.rr-head) .rr-name')].map((e) => e.textContent);
    expect(shown).toEqual(['shoppingcart', 'r0', 'r1', 'r2', 'r3']);
  });

  it('says how many are open, and of those how many nobody was asked to review', () => {
    const { container } = show(REVIEWS);

    expect(container.querySelector('.rr-row:not(.rr-head) .rr-total')?.textContent).toBe('6 abiertos');
    expect(container.querySelector('.rr-rest')?.textContent).toBe('2 sin review pedida · 1 borrador');
  });

  it('adds up what the repos have without a review asked, and says each one’s on its total', () => {
    const other = { repo: 'northwind/recetas', fresh: 4, day: 0, old: 0, unasked: 3, drafts: 1, people: [] };

    const { container } = show({ ...REVIEWS, repos: [...REVIEWS.repos, other] });

    expect(container.querySelector('.legend .rr-rest')?.textContent).toBe('5 sin review pedida · 2 borradores');
    expect([...container.querySelectorAll('.rr-total')].map((e) => e.getAttribute('title'))).toEqual([
      '2 sin review pedida · 1 borrador',
      '3 sin review pedida · 1 borrador',
    ]);
  });

  it('says whom each of their own waits for', () => {
    const { container } = show(REVIEWS);
    const rows = [...container.querySelectorAll('.arow .s')].map((row) => row.textContent);

    for (const text of [
      'luis y sofia solicitaron cambios',
      'espera a carla y un equipo',
      'con la aprobación de luis, falta el merge',
      'aprobado, las reglas de la rama no dejan mergearlo',
      'sin review pedida',
      'falta aprobar los commits nuevos',
    ])
      expect(rows.filter((row) => row?.includes(text))).toHaveLength(1);
  });

  it('puts their approved ones first, apart from the rest', () => {
    const { container } = show({ ...REVIEWS, asked: [] });

    const shown = [...container.querySelectorAll('.att .ag, .att .arow .t')].map((e) => e.textContent);
    expect(shown).toEqual([
      'Listos para mergear',
      'Guardar el carrito',
      'Los demás',
      'Aplicar cupones',
      'Validar totales',
      'Quitar un producto',
      'Cambiar la moneda',
      'Sumar el envío',
    ]);
    expect([...container.querySelectorAll('.arow.ready .t')].map((e) => e.textContent)).toEqual(['Guardar el carrito']);
  });

  it('does not split their own with none approved', () => {
    const { container } = show({ ...REVIEWS, asked: [], own: REVIEWS.own.filter((r) => r.state !== 'approved') });

    expect(container.querySelectorAll('.arow')).toHaveLength(5);
    expect(container.querySelector('.ag')).toBeNull();
  });

  it('shows what each repo has waiting, and who has too many', () => {
    const { container, shell } = show(REVIEWS);

    fireEvent.click(screen.getByRole('button', { name: 'Ver el más antiguo' }));

    expect(container.querySelector('.rr-total')?.textContent).toBe('6 abiertos');
    expect(screen.getByRole('img', { name: 'nuevos: 2, más de 1 día: 1, más de 3 días: 3' })).toBeTruthy();
    expect(container.querySelector('.rr-busy')?.textContent).toContain('luis necesita atención: 4 en cola.');
    expect(shell.openItem).toHaveBeenCalledWith(`${REPO}#6`);
  });

  it('says the team is up to date when nothing waits for its people', () => {
    const { busiest: _busiest, ...repo } = REVIEWS.repos[0]!;

    const { container } = show({ ...REVIEWS, repos: [{ ...repo, team: true }], overloaded: undefined });

    expect(container.querySelector('.rr-row:not(.rr-head) .rr-most')?.textContent).toBe('Equipo al día');
  });

  it('tells the person when the longest queue is theirs', () => {
    show(REVIEWS, 'luis');

    expect(screen.getByText('Tienes la mayor carga: 4 en cola.')).toBeTruthy();
  });

  it('says when there is nothing, without the card of the repos', () => {
    const { container } = show({ asked: [], own: [], repos: [{ repo: REPO, fresh: 0, day: 0, old: 0, unasked: 0, drafts: 0, people: [] }], loads: {} });

    expect(container.querySelector('.lead')?.textContent).toBe('Ninguna review te espera.');
    expect(container.querySelector('.rr-card')).toBeNull();
  });
});
