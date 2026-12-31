import { itemKey, type RunSummary } from '@platform/agents/runs.js';
import { TASK_SKILL } from '@platform/agents/skills.js';
import { sliceOfIssue } from './detail.js';
import { itemRunKeys } from './list.js';
import type { IssueView, RepoGithub, WorkSlice } from './types.js';

// Which runs are an item's: what its Corridas lists and whose files its
// Archivos shows while they go (#1345). One rule for both: the page only
// asks for the files of a run it lists.

// The part of a work whose page `id` is: by its issue in the tracker
// (#1002), or by its pull request.
export function partOf(gh: RepoGithub | undefined, id: string): { work: IssueView; slice: WorkSlice } | null {
  const byIssue = sliceOfIssue(gh, id);
  if (byIssue) return byIssue;

  for (const work of gh?.issues ?? []) {
    const slice = work.slices.find((s) => s.prNumber !== null && `${gh!.repo}#${s.prNumber}` === id);
    if (slice) return { work, slice };
  }

  return null;
}

// A part's runs are recorded under its work, with the part's place or, once
// published, only its pull request. One with neither is the whole work's (its plan).
function ofSlice(run: RunSummary, slice: WorkSlice): boolean {
  if (run.sliceIndex !== undefined) return run.sliceIndex === slice.index;

  return run.prNumber !== undefined && run.prNumber === slice.prNumber;
}

// `pr`: the pull request its page shows, when the item's keys may not have it.
export function runsOfItem(runs: RunSummary[], id: string, gh: RepoGithub | undefined, pr?: number): RunSummary[] {
  const own = new Set(itemRunKeys(id, gh));
  if (gh && pr !== undefined) own.add(`${gh.repo}#${pr}`);
  const part = partOf(gh, id);
  if (!part) return runs.filter((run) => own.has(itemKey(run)));

  const works = new Set(itemRunKeys(part.work.id, gh));

  return runs.filter((run) => own.has(itemKey(run)) || (works.has(itemKey(run)) && ofSlice(run, part.slice)));
}

// With the skill it ran, which its transcript names.
export const withSkill = (run: RunSummary) => ({ ...run, ...(run.taskType in TASK_SKILL ? { skill: TASK_SKILL[run.taskType] } : {}) });
