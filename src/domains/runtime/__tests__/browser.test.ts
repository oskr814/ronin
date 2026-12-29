import { describe, it, expect } from 'vitest';
import { contextOptions } from '../browser.js';

describe('contextOptions', () => {
  it('turns a mobile viewport into a touch, high-density context', () => {
    expect(contextOptions({ width: 390, height: 844, isMobile: true })).toEqual({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 3,
    });
    expect(contextOptions({ width: 1440, height: 900 })).toEqual({ viewport: { width: 1440, height: 900 } });
  });
});
