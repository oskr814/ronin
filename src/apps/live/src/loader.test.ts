// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

// The script a preview's pages carry (public/loader.js): where the chat's
// frame is before the chat itself loads.

const LOADER = readFileSync(new URL('../public/loader.js', `file://${__dirname}/`), 'utf8');

function load(): HTMLIFrameElement {
  window.eval(LOADER);

  return document.getElementById('__ronin-live') as HTMLIFrameElement;
}

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
});

describe('the frame of the chat', () => {
  it('starts minimized the first time', () => {
    const frame = load();

    expect(frame.style.width).toBe('44px');
  });

  it('starts open, on its side, when the page loads again with the chat open', () => {
    sessionStorage.setItem('ronin-live-layout:/__ronin/api', JSON.stringify({ open: true, left: true }));

    const frame = load();

    expect(frame.style.width).toBe('380px');
    expect(frame.style.left).toBe('16px');
  });

  it('starts minimized when what was kept cannot be read', () => {
    sessionStorage.setItem('ronin-live-layout:/__ronin/api', '{');

    const frame = load();

    expect(frame.style.width).toBe('44px');
  });
});
