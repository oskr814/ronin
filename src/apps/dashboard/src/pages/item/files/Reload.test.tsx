// @vitest-environment jsdom
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import { Item } from '../Item.js';
import { detail, doc, itemRead } from '../test-view.js';
import { chooseCommit } from './commits.js';

// Archivos when commits arrive (#955): the page keeps what it shows until
// Recargar, what changed since the last visit goes back to not viewed, and
// the commit selector offers «Desde tu última visita». A server that answers
// with invented files.

const at = '2026-12-12T10:00:00Z';
const H0 = '0'.repeat(40);
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const file = (path: string, line: string) => ({ path, status: 'modified', additions: 1, deletions: 1, patch: `@@ -1 +1 @@\n-viejo\n+${line}` });
const commit = (sha: string, subject: string) => ({ sha, subject, author: 'beto-dev', date: at });

let files: unknown;
let commits: unknown;
let viewed: string[];
// What the server answers to each visit, by the head seen.
let visits: Record<string, { since: string | null; unviewed: string[] }>;
let visited: string[];
let asked: string[];

beforeEach(() => {
  files = { pr: 50, author: 'beto-dev', headSha: H1, files: [file('web/a.ts', 'a = 1'), file('web/b.ts', 'b = 1')], threads: [] };
  commits = { commits: [commit(H0, 'Empezar'), commit(H1, 'Ordenar la lista')], unsent: [], more: false };
  viewed = ['web/a.ts', 'web/b.ts'];
  visits = {};
  visited = [];
  asked = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const url = String(input);
      if (url.endsWith('/files/visit')) {
        const { headSha } = JSON.parse(String(init?.body)) as { headSha: string };
        visited.push(headSha);
        const visit = visits[headSha] ?? { since: null, unviewed: [] };
        viewed = viewed.filter((p) => !visit.unviewed.includes(p));
        return json(visit);
      }
      if (url.endsWith('/files/mine')) return json({ viewed, review: null });
      if (url.endsWith('/commits')) return json(commits);
      if (url.includes('/commits/files')) {
        asked.push(new URL(url, 'http://x').searchParams.get('ref') ?? '');
        return json({ files: [file('web/a.ts', 'a = 2')] });
      }
      if (url.endsWith('/files')) return json(files);
      if (url.endsWith('/changes')) return json({ changes: [], actions: [], owner: null, keepsAt: null });
      if (url.endsWith('/files/questions')) return json({ questions: [] });
      if (url.endsWith('/files/presentation')) return json({ headSha: H1, presentation: null });
      if (url.endsWith('/detail')) return json(PR);
      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  chooseCommit(ID, null);
  resetShell();
  vi.unstubAllGlobals();
});

const PR = detail({
  ref: { kind: 'pr', number: 50 },
  issue: undefined,
  pr: doc({
    number: 50,
    title: 'Ordenar la lista',
    author: 'beto-dev',
    url: 'https://github.com/acme/tienda/pull/50',
    mergeable: 'MERGEABLE',
    baseRefName: 'main',
    headRefName: 'orden',
    isDraft: true,
    reviewDecision: '',
    decisions: [],
  }),
});
const ID = 'acme/tienda#50';
// `reviewed`: the commit of the person's last review.
function show({ reviews = null, reviewed }: { reviews?: Snapshot['reviews']; reviewed?: string } = {}) {
  const reviewers = reviewed ? [{ name: 'Carla-dev', state: 'waiting' as const, sha: reviewed }] : [];
  const read = itemRead({
    item: { id: ID, number: 50, kind: 'pr' },
    detail: { ...PR, pr: { ...PR.pr!, reviewers } },
    doc: 'files',
    me: 'carla-dev',
  });
  showPage(<Item id={read.id} />, { snap: { ...read.snap, reviews }, data: read.data });
}
// A push to the PR while Archivos is shown, and the page reading it again (the bus, its 30 s).
async function push() {
  files = { pr: 50, author: 'beto-dev', headSha: H2, files: [file('web/a.ts', 'a = 2'), file('web/b.ts', 'b = 1'), file('web/c.ts', 'c = 1')], threads: [] };
  commits = { commits: [commit(H0, 'Empezar'), commit(H1, 'Ordenar la lista'), commit(H2, 'Sumar c')], unsent: [], more: false };
  await act(() => queryClient.invalidateQueries({ queryKey: ['item-files', ID] }));
}

describe('Archivos when commits arrive (#955)', () => {
  it('keeps showing what it showed, with Recargar and the commits that arrived, until it is pressed', async () => {
    // Arrange
    show();
    await screen.findByText('2 / 2 vistos');
    visits[H2] = { since: H1, unviewed: ['web/a.ts'] };

    // Act
    await push();
    const reload = await screen.findByRole('button', { name: 'Recargar' });
    await waitFor(() => expect(reload.title).toBe('2222222 Sumar c'));
    const before = document.querySelectorAll('.fcard').length;
    fireEvent.click(reload);

    // Assert
    expect(before).toBe(2);
    await waitFor(() => expect(document.querySelectorAll('.fcard')).toHaveLength(3));
    expect(screen.queryByRole('button', { name: 'Recargar' })).toBeNull();
    expect(await screen.findByText('1 / 3 vistos')).toBeTruthy();
    expect(visited).toEqual([H1, H2]);
  });

  it('takes back from viewed what changed since the last visit, and offers it in the commit selector', async () => {
    // Arrange
    visits[H1] = { since: H0, unviewed: ['web/a.ts'] };
    show();

    // Act
    const counted = await screen.findByText('1 / 2 vistos');
    fireEvent.click(await screen.findByRole('button', { name: /Todos los commits/ }));
    const items = screen.getAllByRole('menuitemradio').map((b) => b.querySelector('b')!.textContent);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Desde tu última visita/ }));

    // Assert
    expect(counted).toBeTruthy();
    expect(items).toEqual(['Todos los commits', 'Desde tu última visita', 'Ordenar la lista', 'Empezar']);
    expect(await screen.findByText('Desde tu última visita · 1')).toBeTruthy();
    await waitFor(() => expect(asked).toEqual([`${H0}..${H1}`]));
    expect(screen.getByText('1 commit', { selector: '.subj' }).getAttribute('title')).toBe('Un clic en el número de una línea la comenta.');
  });

  it('offers what came since their last review, and commenting a line of it in the whole pull request', async () => {
    // Arrange
    visits[H1] = { since: H0, unviewed: [] };
    show({ reviews: { asked: [], own: [], repos: [], loads: {} }, reviewed: H0 });

    // Act
    fireEvent.click(await screen.findByRole('button', { name: /Todos los commits/ }));
    const items = screen.getAllByRole('menuitemradio').map((b) => b.querySelector('b')!.textContent);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Desde tu última review/ }));
    const chosen = await screen.findByText('Desde tu última review · 1');
    fireEvent.click((await screen.findAllByTitle('Comentar esta línea'))[0]!);

    // Assert
    expect(chosen).toBeTruthy();
    expect(items).toEqual(['Todos los commits', 'Desde tu última review', 'Ordenar la lista', 'Empezar']);
    expect(await screen.findByRole('button', { name: /Todos los commits/ })).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.fcard textarea')).toBeTruthy());
  });

  it('says nothing of their last review with Reviews turned off', async () => {
    show({ reviews: null, reviewed: H0 });

    fireEvent.click(await screen.findByRole('button', { name: /Todos los commits/ }));

    expect(screen.queryByRole('menuitemradio', { name: /última review/ })).toBeNull();
  });

  it('offers no «Desde tu última visita» without commits since', async () => {
    // Arrange
    show();
    await screen.findByText('2 / 2 vistos');

    // Act
    fireEvent.click(await screen.findByRole('button', { name: /Todos los commits/ }));

    // Assert
    expect(screen.queryByRole('menuitemradio', { name: /Desde tu última visita/ })).toBeNull();
  });
});
