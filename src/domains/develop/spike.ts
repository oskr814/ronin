import type { Comment } from '@platform/commands/comment.js';
import { openUnmanagedIssues } from '@domains/model/repo-issues.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { issuesWithTableroCommands, tableroIssueCommands } from '@platform/commands/mentions.js';
import { log } from '@platform/logger.js';
import { config } from '@platform/config/config.js';
import type { SpikeCandidate, SpecCandidate, PrototypeCandidate } from './types.js';

export interface IssueCommandCandidates {
  spikes: SpikeCandidate[];
  specs: SpecCandidate[];
  prototypes: PrototypeCandidate[];
}

// What's asked from the tablero on an issue (#446) comes written as the
// command it was before #831 ("@ronin /spike backoffice revisa el checkout",
// platform/commands/mentions.ts's asIssueCommand): the kind, an app and an
// optional instruction. Null without the app: nothing to build a candidate from.
function parseCommand(body: string, kind: string): { appName: string; instruction?: string } | null {
  const match = body.match(new RegExp(`/${kind}\\s+(\\S+)(?:\\s+([\\s\\S]+))?`, 'i'));
  if (!match) return null;

  const instruction = match[2]?.trim();

  return { appName: match[1]!, ...(instruction ? { instruction } : {}) };
}

// The kind a command was asked as: the first "/<kind>" of its body.
const kindOf = (c: Comment): string | undefined => c.body.match(/\/(spike|spec|prototype)\b/i)?.[1]?.toLowerCase();

// Separate module from tick.ts (orchestrator) and github.ts (low-level `gh` layer).
export async function findIssuesNeedingSpike(): Promise<SpikeCandidate[]> {
  return (await findIssueCommands()).spikes;
}

// The spikes, specs and prototypes asked from the tablero on
// the repo's open unmanaged issues. `only` narrows it to those issues: the
// event that names them just happened.
export async function findIssueCommands(only?: number[]): Promise<IssueCommandCandidates> {
  const repo = activeRepo().productRepo;
  const asked = only ?? (await issuesWithTableroCommands(() => repo));
  const found: IssueCommandCandidates = { spikes: [], specs: [], prototypes: [] };
  if (asked.length === 0) return found;

  const open = await openUnmanagedIssues(asked);
  for (const number of asked.filter((n) => open.has(n))) {
    // Per-issue isolation: one that fails must not leave out every other
    // candidate of this tick.
    try {
      const commands = await tableroIssueCommands(repo, number, config.githubLogin);
      const of = (kind: string) => commands.filter((c) => kindOf(c) === kind);
      // The first one's arguments: the common case is exactly one.
      const [spike, spec, prototype] = [of('spike'), of('spec'), of('prototype')];
      // A spike only reads the code: its app is optional.
      if (spike[0]) {
        const { app, text } = spike[0];
        found.spikes.push({ issueNumber: number, ...(app ? { appName: app } : {}), ...(text ? { instruction: text } : {}), trigger: spike });
      }
      const parsedSpec = spec[0] ? parseCommand(spec[0].body, 'spec') : null;
      if (parsedSpec) found.specs.push({ issueNumber: number, ...parsedSpec, trigger: spec });
      const parsedPrototype = prototype[0] ? parseCommand(prototype[0].body, 'prototype') : null;
      if (parsedPrototype) found.prototypes.push({ issueNumber: number, ...parsedPrototype, trigger: prototype });
    } catch (error) {
      log.error(`findIssueCommands: issue #${number} falló al evaluar, se salta este tick`, error);
    }
  }

  return found;
}
