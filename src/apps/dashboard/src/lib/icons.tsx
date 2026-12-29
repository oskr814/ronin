import type { ReactNode } from 'react';

// The icons of an activity's timeline (a request's, a meeting's).
export const ICON: Record<string, ReactNode> = {
  person: (
    <svg viewBox="0 0 24 24">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1-4 4-6 8-6s7 2 8 6" />
    </svg>
  ),
  ronin: (
    <svg viewBox="0 0 24 24">
      <path d="M4 5h16v11H9l-5 4z" />
    </svg>
  ),
  run: (
    <svg viewBox="0 0 24 24">
      <path d="M7 4l12 8-12 8z" />
    </svg>
  ),
  ok: (
    <svg viewBox="0 0 24 24">
      <path d="M5 12l5 5 9-10" />
    </svg>
  ),
  crit: (
    <svg viewBox="0 0 24 24">
      <path d="M12 7v6M12 17h.01" />
    </svg>
  ),
  mail: (
    <svg viewBox="0 0 24 24">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 7l9 6 9-6" />
    </svg>
  ),
  wait: (
    <svg viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l3 2" />
    </svg>
  ),
};

// A skill (plugin/skills): a piece that's added to what the agent knows.
export const SkillIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 7h3a1 1 0 0 0 1-1v-1a2 2 0 0 1 4 0v1a1 1 0 0 0 1 1h3a1 1 0 0 1 1 1v3a1 1 0 0 0 1 1h1a2 2 0 0 1 0 4h-1a1 1 0 0 0-1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-1a2 2 0 0 0-4 0v1a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a2 2 0 0 0 0-4h-1a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1" />
  </svg>
);

// The skill a run follows, by its name.
export const SkillTag = ({ name }: { name: string }) => (
  <span className="skill-tag" title={`Skill: ${name}`}>
    <SkillIcon />
    {name}
  </span>
);

// Two things joined: a command that runs along with the one before.
export const LINK_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" />
  </svg>
);

// A database: a command that loads its data.
export const DATABASE_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <ellipse cx="12" cy="6" rx="7" ry="3" />
    <path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" />
  </svg>
);
