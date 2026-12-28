// Where a finding's card goes, and how tall it can be, between the top and
// the bottom of the diffs in view.

const GAP = 4;
const EDGE = 8;

// `mark`: its underline. Under it if the card fits, or else over it; on neither, on the side with more room, cut to it.
export function fit(height: number, mark: { top: number; bottom: number }, top: number, bottom: number): { height: number; y: number } {
  const below = Math.floor(bottom - EDGE - (mark.bottom + GAP));
  const above = Math.floor(mark.top - GAP - top);
  const under = height <= below || (height > above && below >= above);
  const tall = Math.max(0, Math.min(height, under ? below : above));

  return { height: tall, y: Math.round(under ? mark.bottom + GAP : mark.top - GAP - tall) };
}
