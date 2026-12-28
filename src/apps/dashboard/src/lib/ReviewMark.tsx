// The mark of where a review or a check stands: its icon and its tone, the
// same on a pull request's card and on the lists of Reviews.

export type Tone = 'ok' | 'warn' | 'crit' | 'idle';
export type Icon = 'changes' | 'waiting' | 'done' | 'failed' | 'commented' | 'run';

const PATHS: Record<Icon, string> = {
  changes: 'M6 3h9l4 4v14H6zM12.5 8v6M9.5 11h6M9.5 17.5h6',
  waiting: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3 2',
  done: 'M20 6 9 17l-5-5',
  failed: 'M6 6l12 12M18 6 6 18',
  commented: 'M4 5h16v11H10l-5 4v-4H4z',
  run: 'M8 5l10 7-10 7z',
};

export const Mark = ({ icon, tone }: { icon: Icon; tone: Tone }) => (
  <svg className={`rv-mark ${tone}`} viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATHS[icon]} />
  </svg>
);
