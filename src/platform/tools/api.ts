import { ActionRefused } from '../actions/refused.js';
import { askedPath, type AskedPath, type ToolRead } from './kind.js';

// Any other API (#1670): what an admin says may be read, path by path. `*` is
// one part of a path, and `**`, at its end, whatever follows.

export const MAX_PATHS = 50;

// A path as the admin writes it, or null when it isn't one.
export function readablePath(given: string): string | null {
  const text = given.trim().replace(/\/+$/, '');
  if (!text || text.length > 300 || text.includes('?')) return null;
  try {
    const { parts } = askedPath(text);
    if (!parts.length || parts.slice(0, -1).includes('**')) return null;

    return text;
  } catch {
    return null;
  }
}

function matches(pattern: string, parts: string[]): boolean {
  const shape = askedPath(pattern).parts;
  const open = shape.at(-1) === '**';
  const fixed = open ? shape.slice(0, -1) : shape;
  if (open ? parts.length <= fixed.length : parts.length !== fixed.length) return false;

  return fixed.every((part, i) => part === '*' || part === parts[i]);
}

export function readApi(paths: readonly string[], { parts, query }: AskedPath): ToolRead {
  // tone: keep, an answer to the agent.
  if (!paths.some((path) => matches(path, parts))) throw new ActionRefused(`esa ruta no se puede consultar: solo ${paths.join(', ')}`);
  const text = query.toString();

  return { path: `/${parts.map(encodeURIComponent).join('/')}${text ? `?${text}` : ''}` };
}
