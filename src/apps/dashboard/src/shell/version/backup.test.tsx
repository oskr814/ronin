// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Backup } from '@apps/dashboard/src/pages/settings/components/Backup.js';
import { S } from '../state.js';
import { WorkspaceMenu } from '../WorkspaceMenu.js';

// The installation's backups: Instalación → Respaldos, and the menu when the
// daily one needs someone.

const HOUR = 60 * 60_000;
const before = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const DATA = {
  installed: null,
  pending: [],
  latest: null,
  checkedAt: null,
  failed: false,
  seen: null,
  command: '',
  server: true,
  oneClick: false,
  update: null,
};
const RUNNER = { slots: { used: 0, limit: 3, repos: [] }, queue: [], tick: { slow: [] }, host: null };

const show = (page: React.ReactNode, backup: object | null) =>
  showPage(page, {
    snap: testSnapshot({ access: { admin: true, repos: [] }, github: [], runner: RUNNER } as never),
    data: [[['version'], { ...DATA, backup: backup && { daily: '03:15', state: 'done', reason: '', lastAt: before(5), ...backup } }]],
  });

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  cleanup();
  resetShell();
  Object.assign(S, { page: null });
  vi.unstubAllGlobals();
});

describe('Respaldos', () => {
  it('says how to have one every day where there is none', () => {
    show(<Backup />, { daily: null, state: 'none', lastAt: null });

    expect(screen.getByText(/No hay ningún respaldo/)).toBeTruthy();
    expect(screen.getByText(/scripts\/backup\.sh enable/)).toBeTruthy();
  });

  it('says at what time it goes, and why the last one failed', () => {
    show(<Backup />, { state: 'failed', reason: 'space', lastAt: before(50) });

    expect(screen.getByText(/A las 03:15/)).toBeTruthy();
    expect(screen.getByText(/No queda espacio en el disco/)).toBeTruthy();
  });

  it('is only for a server', () => {
    show(<Backup />, null);

    expect(screen.queryByText('Respaldos')).toBeNull();
  });
});

describe('the menu', () => {
  it.each([
    [{ state: 'failed', reason: 'database' }, 'El respaldo falló'],
    [{ state: 'late', lastAt: before(50) }, 'No se hizo el respaldo'],
  ])('tells an admin the daily one needs them (%j)', (backup, title) => {
    show(<WorkspaceMenu />, backup);
    const trigger = document.querySelector('#ws-trigger')!;
    fireEvent.click(trigger);

    expect(trigger.getAttribute('aria-label')).toContain(title);
    expect(document.querySelector('.up-badge')).not.toBeNull();
    expect(screen.getByRole('menuitem', { name: new RegExp(title) })).toBeTruthy();
  });

  it.each([[{}], [{ daily: null, state: 'failed' }], [{ daily: null, state: 'none', lastAt: null }]])('says nothing otherwise (%j)', (backup) => {
    show(<WorkspaceMenu />, backup);
    fireEvent.click(document.querySelector('#ws-trigger')!);

    expect(document.querySelector('.up-badge')).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /respaldo/i })).toBeNull();
  });
});
