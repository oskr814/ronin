import type { ReviewAssignment } from '../agents/repo-context.js';

export const DEFAULT_REVIEWS = 4;
export const MAX_REVIEWS = 20;

const TEAM = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const LOGIN = /^[\w-]{1,100}$/;

// The repo's choice of who reviews, or null if it isn't one.
export function reviewAssignment(value: unknown): ReviewAssignment | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;

  const { team, max, exclude } = value as Record<string, unknown>;
  if (typeof team !== 'string' || !TEAM.test(team)) return null;
  if (!Number.isInteger(max) || (max as number) < 1 || (max as number) > MAX_REVIEWS) return null;
  if (!Array.isArray(exclude) || exclude.length > 100 || exclude.some((n) => typeof n !== 'string' || !LOGIN.test(n))) return null;

  return { team, max: max as number, exclude: [...new Set(exclude as string[])] };
}
