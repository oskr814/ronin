// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #1499: a tab opened before an update loads the new code by itself, with
// nothing written lost. The module starts over in each test, as a page does.

const reload = vi.hoisted(() => vi.fn());
vi.mock('../shell/lazy.js', () => ({ reloadOnce: reload }));

const answer = (version: string) => Promise.resolve(new Response('{}', { headers: { 'X-Dashboard-Version': version } }));

let fresh: typeof import('./fresh.js');
let stop: () => void;
let hidden = false;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  reload.mockClear();
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  document.body.innerHTML = '';
  history.replaceState(null, '', '/pedidos/12');
  fresh = await import('./fresh.js');
  stop = fresh.watchFresh(() => {});
});

afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// The page as it was opened, and then an answer of the new version.
async function updated() {
  await fresh.watched('GET', answer('a'));
  await fresh.watched('GET', answer('b'));
}

const later = async (ms: number) => {
  vi.advanceTimersByTime(ms);
  await fresh.watched('GET', answer('b'));
};

describe('a page opened before an update', () => {
  it('stays while the version is the same', async () => {
    // Act
    await fresh.watched('GET', answer('a'));
    vi.advanceTimersByTime(60_000);
    await fresh.watched('GET', answer('a'));

    // Assert
    expect(reload).not.toHaveBeenCalled();
  });

  it('loads again after a while without being touched, not under the person’s hands', async () => {
    // Act
    await updated();
    const atOnce = reload.mock.calls.length;
    await later(20_000);
    document.dispatchEvent(new Event('pointerdown'));
    await later(20_000);
    const inUse = reload.mock.calls.length;
    await later(10_000);

    // Assert
    expect([atOnce, inUse]).toEqual([0, 0]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('loads again on going to another page', async () => {
    // Arrange
    await updated();

    // Act
    history.pushState(null, '', '/pedidos/13');
    await later(0);

    // Assert
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('loads again as soon as the tab is out of sight', async () => {
    // Arrange
    await updated();

    // Act
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));

    // Assert
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('with something that would be lost, it waits', () => {
  it('for what is written in a box, and for what another place keeps', async () => {
    // Arrange
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = 'Que también salga en el PDF';
    const release = fresh.holdReload(() => true);
    await updated();

    // Act
    await later(60_000);
    box.value = '';
    await later(60_000);
    const held = reload.mock.calls.length;
    release();
    await later(0);

    // Assert
    expect(held).toBe(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('for a form changed on this page, until the person leaves it', async () => {
    // Arrange
    document.body.innerHTML = '<input />';
    await updated();
    document.querySelector('input')!.dispatchEvent(new Event('input', { bubbles: true }));

    // Act
    await later(60_000);
    const onTheForm = reload.mock.calls.length;
    history.pushState(null, '', '/pedidos');
    await later(0);

    // Assert
    expect(onTheForm).toBe(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('for a message on its way', async () => {
    // Arrange
    await updated();
    let sent!: (response: Response) => void;
    const sending = fresh.watched('POST', new Promise((resolve) => (sent = resolve)));

    // Act
    await later(60_000);
    const onItsWay = reload.mock.calls.length;
    sent(await answer('b'));
    await sending;

    // Assert
    expect(onItsWay).toBe(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
