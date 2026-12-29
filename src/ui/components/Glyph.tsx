// An icon that goes in a line of text: as tall as its letters and in their
// color, in the dashboard, the portal and the chat of a preview. It has its
// measures on it, so none of them needs a style for it.

const PATHS = {
  check: 'M5 12.5l4.5 4.5L19 7',
  close: 'M6 6l12 12M18 6L6 18',
  // Opens somewhere else.
  out: 'M7 17L17 7M8 7h9v9',
  // What it's doing, and a fold: turned, it's open.
  right: 'M9 6l6 6-6 6',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  // Goes along with another one.
  link: 'M10 14a4 4 0 0 0 5.7 0l3.5-3.5a4 4 0 0 0-5.7-5.7L12 6.3M14 10a4 4 0 0 0-5.7 0l-3.5 3.5a4 4 0 0 0 5.7 5.7l1.5-1.5',
  pencil: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  todo: 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z',
};

export type GlyphName = keyof typeof PATHS;

// `label`: what it says, when no text beside it does.
export function Glyph({ name, label }: { name: GlyphName; label?: string }) {
  return (
    <svg
      className="glyph"
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ verticalAlign: '-0.125em' }}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
