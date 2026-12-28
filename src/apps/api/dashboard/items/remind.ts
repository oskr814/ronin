import { sameLogin } from '@platform/integrations/contract/login.js';
import type { ChangeComment } from '@platform/integrations/contract/code-review.js';
import type { Discussion } from './types.js';

// Reminding whoever a pull request waits for: a comment of the person's that
// names them, so the integration notifies them. Once a day at most: the
// comment carries a mark, looked for before sending another.

const REMIND_MARKER = '<!-- ronin:remind -->';
const AGAIN_MS = 24 * 60 * 60_000;

// Whom it waits for, but for whoever reminds. A team isn't named: the page
// has its name, not the one it's mentioned by.
export const toRemind = (pr: Pick<Discussion, 'reviewers'>, login: string | null | undefined): string[] =>
  (pr.reviewers ?? []).filter((r) => r.state === 'waiting' && !r.team && !(login && sameLogin(r.name, login))).map((r) => r.name);

export function remindText(people: string[]): string {
  const named = people.map((name) => `@${name}`);
  const all = named.length > 1 ? `${named.slice(0, -1).join(', ')} y ${named.at(-1)}` : named[0];

  return `${all}: sigue pendiente ${named.length > 1 ? 'su' : 'tu'} review.\n\n${REMIND_MARKER}`;
}

// Whether everyone it would name was already reminded within the day.
export function justReminded(comments: Array<Pick<ChangeComment, 'body' | 'createdAt'>>, people: string[], now = Date.now()): boolean {
  const recent = comments.filter((c) => c.body.includes(REMIND_MARKER) && now - c.createdAt.getTime() < AGAIN_MS);
  const named = new Set(recent.flatMap((c) => [...c.body.matchAll(/@([\w-]+)/g)].map((m) => m[1]!.toLowerCase())));

  return people.every((name) => named.has(name.toLowerCase()));
}
