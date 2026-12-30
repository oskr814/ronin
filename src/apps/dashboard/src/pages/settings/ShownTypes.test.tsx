// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { ShownTypes } from './components/Integrations/ShownTypes.js';
import type { Integrations } from './model.js';
import { ChangeContext } from './parts.js';

// How each type of a tracker is listed, in Ajustes (#1615).

const X = {
  shown: {
    github: null,
    linear: null,
    jira: {
      connection: '11',
      types: [
        { id: '2', name: 'Historia', shown: 'issue', options: ['issue', 'hidden'] },
        { id: '1', name: 'Épico', shown: 'project', options: ['project', 'hidden'] },
        { id: '5', name: 'Iniciativa', shown: 'hidden', options: ['hidden'] },
      ],
    },
  },
} as unknown as Integrations;

const calls: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') calls.push({ path: new URL(String(input), 'http://x').pathname, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(X), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const show = (tracker: 'github' | 'jira') =>
  showPage(
    <ChangeContext.Provider value={(run) => run()}>
      <ShownTypes x={X} tracker={tracker} />
    </ChangeContext.Provider>,
    { snap: testSnapshot({ repos: [] }) },
  );
const select = (name: string) => screen.queryByLabelText<HTMLSelectElement>(`Cómo se muestra: ${name}`);

describe('Ajustes → Qué se muestra (#1615)', () => {
  it('offers each type only what it can be, and says the one that can not change', () => {
    show('jira');

    expect([...select('Historia')!.options].map((o) => o.text)).toEqual(['Issue', 'No se muestra']);
    expect([...select('Épico')!.options].map((o) => o.text)).toEqual(['Proyecto', 'No se muestra']);
    expect(select('Iniciativa')).toBeNull();
    expect(screen.getByText('Iniciativa')).toBeTruthy();
  });

  it('saves the one chosen', async () => {
    show('jira');

    fireEvent.change(select('Historia')!, { target: { value: 'hidden' } });

    await waitFor(() => expect(calls).toEqual([{ path: '/api/settings/integrations/jira/shown', body: { connection: '11', type: '2', shown: 'hidden' } }]));
  });

  it("isn't there for a tracker the workspace doesn't use", () => {
    show('github');

    expect(screen.queryByText('Qué se muestra')).toBeNull();
  });
});
