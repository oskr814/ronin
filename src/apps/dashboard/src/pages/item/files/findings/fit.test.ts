import { describe, expect, it } from 'vitest';
import { fit } from './fit.js';

// The diffs in view, from 100 to 800.
const at = (height: number, top: number) => fit(height, { top, bottom: top + 20 }, 100, 800);

describe('fit', () => {
  it('goes under its underline when it fits', () => {
    expect(at(300, 200)).toEqual({ height: 300, y: 224 });
  });

  it('goes over it when it only fits there', () => {
    expect(at(300, 700)).toEqual({ height: 300, y: 396 });
  });

  it('is cut to the room under it when it fits on neither side', () => {
    expect(at(560, 400)).toEqual({ height: 368, y: 424 });
  });

  it('is cut to the room over it when there is more there', () => {
    expect(at(560, 500)).toEqual({ height: 396, y: 100 });
  });
});
