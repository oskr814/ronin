// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { Item } from '@apps/dashboard/src/pages/item/Item.js';
import type { Doc } from '@apps/dashboard/src/pages/item/model.js';
import { detail, doc, headAction, item, itemRead } from '@apps/dashboard/src/pages/item/test-view.js';
import { askLabel, changeReviewers, firstChoice, proposed, type Choices } from './reviewer-picker.js';
import type { Reviewer } from './review-card.js';

let posted: unknown[];
let choices: Choices;
const REVIEWS = (people: string[], loads: Record<string, number>): Snapshot['reviews'] => ({
  asked: [],
  own: [],
  repos: [{ repo: item().repo, fresh: 0, day: 0, old: 0, unasked: 0, drafts: 0, people }],
  loads,
});

beforeEach(() => {
  posted = [];
  choices = { knows: ['luis'], people: ['bruno', 'luis', 'marta'], teams: [] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(String(input), 'http://x');
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (init?.method === 'POST' && url.pathname.endsWith('/decision')) posted.push(JSON.parse(String(init.body)));
      const q = url.searchParams.get('q') ?? '';

      return json(url.pathname.endsWith('/reviewers') ? { ...choices, people: choices.people.filter((p) => p.includes(q)) } : {});
    }),
  );
});
afterEach(() => {
  cleanup();
  changeReviewers(itemRead({ doc: 'pr' }).id, false);
  resetShell();
  vi.unstubAllGlobals();
});

function show(
  reviewers: Reviewer[],
  reviews = REVIEWS(['carla', 'eva'], { carla: 2, luis: 1 }),
  { author = 'ana-dev', actions = [] as ReturnType<typeof headAction>[], over = {} as Partial<Doc>, checks = item().pr!.checks } = {},
) {
  const pr = doc({ number: 42, author, baseRefName: 'main', headRefName: 'feat/cupones', reviewers, ...over });
  const read = itemRead({ doc: 'pr', item: { pr: { ...item().pr!, reviewDecision: '', checks } }, detail: detail({ pr, actions }) });
  const shell = testShell();
  showPage(<Item id={read.id} />, { shell, snap: { ...read.snap, reviews }, data: read.data });

  return { id: read.id, shell, card: screen.getByRole('region', { name: 'Estado de la review' }) };
}
const chips = (card: HTMLElement) =>
  [...card.querySelectorAll('.rp-who')].map((b) => [b.querySelector('.rp-name')?.textContent, b.getAttribute('aria-pressed')]);

describe('asking for the first review', () => {
  it('proposes who knows the code, then who reviews there with the least to do', async () => {
    const { card, shell } = show([]);

    const button = await within(card).findByRole('button', { name: 'Pedir a luis' });
    expect(card.textContent).toContain('Falta pedir review');
    expect(chips(card)).toEqual([
      ['luis', 'true'],
      ['eva', 'false'],
      ['carla', 'false'],
    ]);
    fireEvent.click(button);

    await waitFor(() => expect(posted).toEqual([{ decision: 'reviewers', ask: ['luis'], drop: [] }]));
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Se pidió la review a luis.'));
  });

  it('says it on their own even when they may approve it, but not on another person’s', async () => {
    const actions = [headAction('approve')];
    const { card } = show([], undefined, { actions });
    await within(card).findByRole('button', { name: 'Pedir a luis' });
    const own = card.textContent;
    cleanup();

    const others = show([], undefined, { author: 'eva', actions }).card;

    expect(own).toContain('Falta pedir review');
    expect(own).not.toContain('Pendiente tu review');
    expect(others.textContent).toContain('Pendiente tu review');
    expect(others.querySelector('.rp')).toBeNull();
  });

  it('comes first on their own with a check failing or a conflict, and the checks still open', async () => {
    const checks = [{ name: 'lint', outcome: 'failed' as const }];
    const { card } = show([], undefined, { over: { mergeable: 'CONFLICTING' }, checks });
    await within(card).findByRole('button', { name: 'Pedir a luis' });

    fireEvent.click(within(card).getByRole('button', { name: 'Ver los checks: Checks 0/1' }));

    expect(card.textContent).toContain('Falta pedir review');
    expect(card.querySelector('.rv-list')?.textContent).toBe('lintFalló');
  });

  it('is not there on a draft', () => {
    const { card } = show([], undefined, { over: { isDraft: true } });

    expect(card.textContent).toContain('En borrador');
    expect(card.querySelector('.rp')).toBeNull();
  });

  it('leaves their own to them with nobody else in the repository', async () => {
    choices = { knows: [], people: [], teams: [] };
    const { card } = show([], REVIEWS([], {}), { actions: [headAction('approve')] });

    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/reviewers'))).toBe(true));

    expect(card.textContent).toContain('Pendiente tu review');
  });

  it('asks someone found by their name too', async () => {
    const { card } = show([]);
    await within(card).findByRole('button', { name: 'Pedir a luis' });

    fireEvent.click(within(card).getByRole('button', { name: 'Buscar a otra persona o a un equipo' }));
    fireEvent.change(within(card).getByRole('searchbox'), { target: { value: 'mar' } });
    fireEvent.click(await within(card).findByRole('button', { name: /marta/ }));
    fireEvent.click(await within(card).findByRole('button', { name: 'Pedir a luis y marta' }));

    await waitFor(() => expect(posted).toEqual([{ decision: 'reviewers', ask: ['luis', 'marta'], drop: [] }]));
  });

  it('proposes only the repository’s team, goes on with the rest of it, and finds others by their name', async () => {
    choices = { knows: ['bruno', 'luis'], people: ['bruno', 'luis', 'marta'], teams: [], team: ['luis', 'eva', 'iris', 'marcos', 'marina', 'ana-dev'] };
    const { card } = show([], REVIEWS(['carla'], { marcos: 2, eva: 1 }));
    await within(card).findByRole('button', { name: 'Pedir a luis' });
    const listed = () => [...card.querySelectorAll('.rp-found button .nm, .rp-found p')].map((e) => e.textContent);

    fireEvent.click(within(card).getByRole('button', { name: 'Buscar a otra persona o a un equipo' }));
    const first = listed();
    fireEvent.change(within(card).getByRole('searchbox'), { target: { value: 'mar' } });
    await within(card).findByRole('button', { name: /marta/ });

    expect(chips(card).map(([name]) => name)).toEqual(['luis', 'iris', 'marina']);
    expect(first).toEqual(['eva', 'marcos']);
    expect(listed()).toEqual(['marcos', 'Fuera del equipo', 'marta']);
  });

  it('with the integration’s limit hit, still searches the team and says when the rest is back', async () => {
    choices = { knows: [], people: [], teams: [], team: ['luis', 'eva', 'iris', 'marina'], limitedUntil: new Date(2099, 0, 1, 15, 42).toISOString() };
    const { card } = show([], REVIEWS([], { marina: 3 }));
    fireEvent.click(await within(card).findByRole('button', { name: 'Buscar a otra persona o a un equipo' }));

    fireEvent.change(within(card).getByRole('searchbox'), { target: { value: 'mar' } });
    const atOnce = [...card.querySelectorAll('.rp-found .nm')].map((e) => e.textContent);
    const said = await within(card).findByText(/vuelve a las/);

    expect(atOnce).toEqual(['marina']);
    expect(said.textContent).toBe('La búsqueda fuera del equipo vuelve a las 15:42.');
  });

  it('asks a team too, and takes it back', async () => {
    choices = { knows: [], people: [], teams: ['pagos'] };
    const { card, shell } = show([]);

    fireEvent.click(await within(card).findByRole('button', { name: 'Buscar a otra persona o a un equipo' }));
    fireEvent.click(await within(card).findByRole('button', { name: /pagos/ }));
    fireEvent.click(await within(card).findByRole('button', { name: 'Pedir a pagos' }));
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Se pidió la review a pagos.'));

    expect(posted).toEqual([{ decision: 'reviewers', ask: ['team:pagos'], drop: [] }]);
  });

  it('is not there with nobody else in the repository, nor with Reviews off', async () => {
    choices = { knows: [], people: [], teams: [] };
    const { card } = show([], REVIEWS([], {}));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/reviewers'))).toBe(true));
    expect(card.textContent).toContain('Falta la review de otra persona');
    cleanup();

    expect(show([], null).card.querySelector('.rp')).toBeNull();
  });
});

describe('changing the reviewers', () => {
  it('asks another person in the place of who was asked', async () => {
    const { card, id } = show([{ name: 'luis', state: 'waiting' }]);
    expect(card.querySelector('.rp')).toBeNull();

    changeReviewers(id, true);
    fireEvent.click(await within(card).findByRole('button', { name: /eva/ }));
    fireEvent.click(within(card).getByRole('button', { name: /luis/ }));
    fireEvent.click(within(card).getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(posted).toEqual([{ decision: 'reviewers', ask: ['eva'], drop: ['luis'] }]));
    await waitFor(() => expect(card.querySelector('.rp')).toBeNull());
  });
});

describe('whom to propose', () => {
  it('never takes just anybody, nor repeats a name written another way', () => {
    const shown = proposed({ knows: ['Luis'], reviewing: ['luis', 'carla', 'ana'], loads: {}, not: ['ANA'] });

    expect(shown).toEqual(['Luis', 'carla']);
  });

  it('chooses nobody from the start without who knows it, or when they have too many', () => {
    expect([firstChoice([], ['carla'], {}), firstChoice(['luis'], ['luis'], { Luis: 4 })]).toEqual([[], []]);
  });

  it('says whom it asks', () => {
    expect([[], ['a'], ['a', 'b'], ['a', 'b', 'c'], ['a', 'b', 'team:c']].map(askLabel)).toEqual([
      'Elige a alguien',
      'Pedir a a',
      'Pedir a a y b',
      'Pedir a 3 personas',
      'Pedir a 3 revisores',
    ]);
  });
});
