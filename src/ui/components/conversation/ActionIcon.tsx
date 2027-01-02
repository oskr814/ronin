import type { ReactNode } from 'react';

// What a card of the chat does, drawn before its title (#1673): one icon for
// each kind of action, in the color of the text. Green and red are for how it
// ended. Its title says the same, so nobody has to read the icon.

const KINDS = {
  approve: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.5 2.8 2.8L16 9.5" />
    </>
  ),
  changes: <path d="M4 5h16v12H10l-4 3.5V17H4zM12 8v6M9 11h6" />,
  merge: (
    <>
      <circle cx="6" cy="5" r="2.5" />
      <circle cx="6" cy="19" r="2.5" />
      <circle cx="18" cy="12" r="2.5" />
      <path d="M6 7.5v9M6 7.5c0 3 3 4.5 9.5 4.5" />
    </>
  ),
  // Merged later, once it's ready.
  autoMerge: (
    <>
      <circle cx="5" cy="4.5" r="2.5" />
      <circle cx="5" cy="19.5" r="2.5" />
      <path d="M5 7v10M5 7c0 2.5 1.5 4 4.5 4.3M16.5 11v3l2 1.5" />
      <circle cx="16.5" cy="14" r="5.5" />
    </>
  ),
  comment: <path d="M4 5h16v12H10l-4 3.5V17H4zM8 9.5h8M8 12.5h5" />,
  close: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m9 9 6 6M15 9l-6 6" />
    </>
  ),
  create: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8M8 12h8" />
    </>
  ),
  edit: <path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" />,
  start: <path d="M7 4.5v15l12-7.5z" />,
  pause: <path d="M8 5v14M16 5v14" />,
  spec: <path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6" />,
  look: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  again: <path d="M20 12a8 8 0 1 1-2.5-5.8M20 3v4.5h-4.5" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  screen: <path d="M3 5h18v14H3zM3 9h18" />,
} satisfies Record<string, ReactNode>;

type Kind = keyof typeof KINDS;

// By the action's id (items/types.ts's ActionId, and the chat's own).
const KIND_OF: Record<string, Kind> = {
  approve: 'approve',
  'approve-spec': 'approve',
  'request-changes': 'changes',
  'pr-change': 'changes',
  'part-change': 'changes',
  merge: 'merge',
  'resolve-conflicts': 'merge',
  'link-pr': 'merge',
  'auto-merge-on': 'autoMerge',
  'auto-merge-off': 'autoMerge',
  comment: 'comment',
  'reply-comment': 'comment',
  'publish-findings': 'comment',
  'request-message': 'comment',
  'request-propose': 'comment',
  'close-pr': 'close',
  'close-issue': 'close',
  'discard-work': 'close',
  'cancel-run': 'close',
  'finish-work': 'approve',
  'request-decide': 'approve',
  'new-issue': 'create',
  'tool-connect': 'create',
  'propose-issues': 'create',
  brief: 'clock',
  'brief-adjust': 'clock',
  'task-change': 'clock',
  'edit-pr': 'edit',
  'edit-issue': 'edit',
  'plan-change': 'edit',
  'to-draft': 'edit',
  'to-ready': 'approve',
  assign: 'start',
  unblock: 'start',
  'resume-work': 'start',
  'pause-work': 'pause',
  spec: 'spec',
  spike: 'look',
  'internal-review': 'look',
  'rerun-checks': 'again',
  'retry-spec': 'again',
  'retry-writes': 'again',
  prototype: 'screen',
  'preview-vars': 'screen',
};

// None for an action without one: its title is enough.
export function ActionIcon({ actions }: { actions: string[] }) {
  const kinds = [...new Set(actions.flatMap((action) => KIND_OF[action] ?? []))];
  if (!kinds.length) return null;

  return (
    <span className="cv-act-ic" aria-hidden="true">
      {kinds.map((kind) => (
        <svg key={kind} viewBox="0 0 24 24">
          {KINDS[kind]}
        </svg>
      ))}
    </span>
  );
}
