import { Logo } from '@apps/dashboard/src/lib/logos.js';
import { JenkinsLogo } from './JenkinsLogo.js';
import { BOXES, PATHS } from './paths.js';

// A tool's logo; any other API's, two braces.
export function ToolLogo({ kind, name }: { kind: string; name: string }) {
  if (kind === 'jenkins') return <JenkinsLogo />;
  if (kind === 'sentry') return <Logo name="sentry" title={name} />;
  if (Object.hasOwn(PATHS, kind))
    return (
      <svg className="int-logo" viewBox={BOXES[kind] ?? '0 0 24 24'} role="img" aria-label={name} fill="currentColor">
        <path d={PATHS[kind]} />
      </svg>
    );

  return (
    <svg
      className="int-logo line"
      viewBox="0 0 24 24"
      role="img"
      aria-label={name}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 4c-3 0-3 2-3 4s0 4-2 4c2 0 2 2 2 4s0 4 3 4M16 4c3 0 3 2 3 4s0 4 2 4c-2 0-2 2-2 4s0 4-3 4" />
    </svg>
  );
}
