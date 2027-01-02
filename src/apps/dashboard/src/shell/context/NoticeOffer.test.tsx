// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { NoticeOffer } from './NoticeOffer.js';

// The browser's notices, offered while an answer takes long (#1197).

const turnOn = vi.fn(async (_me: string, _key: string): Promise<object | null> => ({ devices: [] }));
const support = vi.hoisted(() => ({ value: 'ask' }));
vi.mock('@apps/dashboard/src/lib/notices/device.js', () => ({ supportHere: () => support.value, turnOn: (me: string, key: string) => turnOn(me, key) }));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  support.value = 'ask';
  turnOn.mockClear();
  vi.stubGlobal(
    'fetch',
    async () => new Response(JSON.stringify({ key: 'BPkx', devices: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = () => showPage(<NoticeOffer />, { snap: testSnapshot({ me: 'ana-dev' }) });
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

describe('NoticeOffer', () => {
  it('waits for the answer to take long, and turns them on', async () => {
    show();

    await pass(5_000);
    const early = screen.queryByRole('button', { name: 'Avisarme' });
    await pass(16_000);
    fireEvent.click(await screen.findByRole('button', { name: 'Avisarme' }));
    await pass(100);

    expect(early).toBeNull();
    expect(turnOn).toHaveBeenCalledWith('ana-dev', 'BPkx');
    expect(screen.queryByRole('button', { name: 'Avisarme' })).toBeNull();
  });

  it('is offered once: «Ahora no» is for good', async () => {
    show();
    await pass(21_000);
    fireEvent.click(await screen.findByRole('button', { name: 'Ahora no' }));
    cleanup();

    show();
    await pass(21_000);

    expect(screen.queryByRole('button', { name: 'Avisarme' })).toBeNull();
    expect(turnOn).not.toHaveBeenCalled();
  });

  it.each(['on', 'blocked', 'insecure', 'iphone', 'unsupported'])("isn't offered where it's %s", async (value) => {
    support.value = value;
    show();

    await pass(21_000);

    expect(screen.queryByRole('button', { name: 'Avisarme' })).toBeNull();
  });
});
