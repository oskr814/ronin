import { randomUUID } from 'node:crypto';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';

// The pull request a preview shows, read and answered through the active
// repo's code integration (#970), with the connection's credential.

// What a preview reads of its change.
export type PreviewChange = Pick<ExternalChange, 'state' | 'headSha' | 'branch' | 'base' | 'fromFork' | 'title' | 'body'>;

// Lists bring up to this many open changes: a repo with more leaves the
// oldest ones' previews to be taken down as if they were closed.
const OPEN_CHANGES_LIMIT = 300;

export async function readPreviewChange(prNumber: number): Promise<ExternalChange> {
  const repo = await codeOf(activeRepo().productRepo);

  return repo.code.getChange(repo.change(prNumber));
}

// How long a preview someone asked for waits, in all, for a limit of the
// integration to be over; and a bit more than it says, for its clock.
const LIMIT_WAIT_MS = 10 * 60_000;
const LIMIT_MARGIN_MS = 2_000;

// The same, waiting for a limit instead of failing what was asked. `waiting`
// is told once. A limit that's further away than the wait fails, as anything else.
export async function readPreviewChangeWaiting(prNumber: number, waiting: () => Promise<void>, maxMs = LIMIT_WAIT_MS): Promise<ExternalChange> {
  const deadline = Date.now() + maxMs;

  for (let told = false; ;) {
    try {
      return await readPreviewChange(prNumber);
    } catch (error) {
      if (!isIntegrationError(error, 'rate_limited') || !error.resetAt) throw error;

      const wait = Math.max(0, error.resetAt.getTime() - Date.now()) + LIMIT_MARGIN_MS;
      if (Date.now() + wait > deadline) throw error;

      if (!told) await waiting();
      told = true;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

// The head commit of each open change of the active repo, by the number
// the previews go by: what decides which previews still have one to show,
// and which ones fell behind it.
export async function openChangeHeads(prNumbers: number[]): Promise<Map<number, string>> {
  const repo = await codeOf(activeRepo().productRepo);
  const open = new Map((await repo.code.listChanges(repo.project, { state: 'open', first: OPEN_CHANGES_LIMIT })).map((c) => [c.number, c.headSha]));
  const heads = new Map<number, string>();
  for (const prNumber of prNumbers) {
    const head = open.get(prNumber);
    if (head !== undefined) heads.set(prNumber, head);
  }

  return heads;
}

// A comment of ronin's on the change. With an account that doesn't tell
// ronin apart from a person (personal mode), it carries the visible
// signature, as what the outbox sends. Each one is a new comment: a pause
// told twice is two pauses.
export async function commentOnPreviewChange(prNumber: number, body: string): Promise<void> {
  const repo = await codeOf(activeRepo().productRepo);

  await repo.code.comment(repo.change(prNumber), body, `preview:${randomUUID()}`, undefined, { firstTry: true });
}
