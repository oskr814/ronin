import { withoutSignature } from '@platform/integrations/contract/signature.js';
import type { RunScope, ValidAction } from './catalog.js';
import { GITHUB } from './catalog/reads.js';

// The description of the run's pull request as the agent last read it: what
// pr.update-body replaces whole, so what somebody wrote there meanwhile would
// be lost. The host has no way to write it only if it didn't change.

const seen = new WeakMap<RunScope, string>();

const plain = (body: string) => withoutSignature(body.replace(/\r\n/g, '\n')).trim();

export const sawBody = (scope: RunScope, body: string): void => void seen.set(scope, plain(body));

function bodyIn(scope: RunScope, action: ValidAction, read: Record<string, unknown>): unknown {
  if (action.name === 'read.item') return read.pr === scope.prNumber ? read.body : undefined;
  if (action.name !== GITHUB || typeof read.raw !== 'string') return undefined;
  if (!new RegExp(`/(?:pulls|issues)/${scope.prNumber}/?$`).test(action.input.path) || action.input.as !== 'json') return undefined;

  return (JSON.parse(read.raw) as { body?: string | null }).body ?? '';
}

// What it read, when it was that description: whole, or GitHub's answer by its path.
export function noteBody(scope: RunScope, action: ValidAction, read: Record<string, unknown>): void {
  const body = scope.prNumber === undefined ? undefined : bodyIn(scope, action, read);
  if (typeof body === 'string') sawBody(scope, body);
}

// Why it can't replace the one there is now; null when it's the one it read.
export function refusedUnseen(scope: RunScope, current: string): string | null {
  const read = seen.get(scope);
  // tone: keep, answers to the agent.
  if (read === undefined) return 'primero lee la descripción del PR con read.item: se reemplaza entera, y alguien pudo cambiarla';
  if (read !== plain(current))
    // tone: keep, an answer to the agent.
    return 'alguien cambió la descripción del PR mientras trabajabas: vuelve a leerla con read.item y haz tu cambio sobre la de ahora, sin quitar lo que agregó';

  return null;
}
