import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { issueResource, prResource } from '@platform/locks/locks.js';
import { resolveIntegration } from '@platform/integrations/registry/registry.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { applyTracked } from '@domains/model/ingest.js';
import { branchIdOf } from '@domains/model/stack.js';
import { PR_CLOSED } from '@apps/api/webhooks/events.js';
import { ActionError } from '../actions.js';
import { expireWorkDetails, itemDetail, refIssue } from '../detail.js';
import { expireItem } from '../freshness.js';
import { expireGithub } from '../github.js';
import { forgetOpen } from '../tracker.js';
import { trackerNumbered } from '@platform/integrations/registry/numbered-issues.js';
import type { ItemRef, Wake } from '../types.js';
import type { itemContext } from './context.js';

// Actualizar (#1293), in an item's Acciones: for when someone sees that what
// ronin shows isn't what the integration has. It reads the issue and its
// pull request again, now, and corrects the model with them.

type Ctx = NonNullable<Awaited<ReturnType<typeof itemContext>>>;

async function trackedIssue(repo: string, ref: ItemRef): Promise<ExternalWork | null> {
  if (ref.kind === 'work') return (await resolveIntegration(ref.tracker.connectionId, 'issues')).get(ref.tracker);

  const number = refIssue(ref);
  const numbered = number === undefined ? null : await trackerNumbered(repo);

  return numbered && number !== undefined ? numbered.issues.get(numbered.ref(number)) : null;
}

export async function refreshItem({ entry, ref }: Pick<Ctx, 'entry' | 'ref'>, wake?: Wake): Promise<Record<string, never>> {
  const repo = entry.productRepo;
  const pr = ref.kind === 'pr' ? ref.number : ref.pr;
  const issue = refIssue(ref);

  const numbers = [issue, pr].filter((n): n is number => n !== undefined);
  expireItem(repo, numbers);
  if (ref.kind === 'work') expireWorkDetails(ref.id);
  expireGithub(repo, { wait: true });

  const read = await itemDetail(entry, ref);
  if (read.error) throw new ActionError(`No se pudo leer de la integración: ${read.error}`);
  // Closed or given to someone else there, it leaves what the sidebar lists.
  if (ref.kind === 'work') forgetOpen(ref.tracker.connectionId);

  const tracked = await trackedIssue(repo, ref);
  if (tracked) await applyTracked(getDb(), repo, tracked);
  // The pull request's state is the planner's to settle: its run, now.
  const work = ref.kind === 'work' ? [issueResource(branchIdOf(ref.key))] : issue !== undefined ? [issueResource(issue)] : [];
  const resources = [...work, ...(pr !== undefined ? [prResource(pr)] : [])];
  // One that's over finishes its work, as when its merge is heard of.
  const over = read.pr !== undefined && read.pr.state !== 'OPEN';
  await (wake ?? (async () => {}))(repo, resources, over ? PR_CLOSED : ['issues']).catch((error) =>
    log.error(`tablero: no se pudo poner al día ${repo} en el modelo; lo hace el próximo tick`, error),
  );

  return {};
}
