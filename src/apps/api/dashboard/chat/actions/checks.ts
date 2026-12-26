import { prOfItem } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { checksOf } from '@platform/actions/checks.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';

// What the chat reads of a pull request's CI (#1190, `read.checks`): only of one the person sees.

// tone: keep, an answer to the agent.
export const NO_PR = 'Ese issue no tiene un pull request, o quien te escribió no lo ve en ronin.';

export async function readChecks(person: Person, id: string): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const found = await prOfItem(person.access, id);
  if (!found) return { why: NO_PR };

  return { result: await checksOf(await codeOf(found.entry.productRepo), found.prNumber) };
}
