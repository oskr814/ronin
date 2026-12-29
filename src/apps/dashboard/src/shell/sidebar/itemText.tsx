import type { ReactNode } from 'react';
import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { clock, runKind } from '@apps/dashboard/src/lib/runs.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { short } from '@ui/time.js';
import type { Item } from '../state.js';

// What a sidebar row says of its item: its reference, its age, what it
// waits for and the line under its title.

// In its repo's words (#611): «#12», «pull request #12».
export function itemRef(item: Item, w: Words) {
  // A work of another tracker has no issue number: its key (ENG-12, #501).
  // One with a number is the repo's own on GitHub: «#12», even where the
  // workspace's tracker names its issues by key (Linear, JIRA).
  if (item.kind === 'issue') return item.number !== undefined ? `#${item.number}` : (item.key ?? '');
  if (item.kind === 'pr') return `${w.change.one} ${w.change.ref(item.number ?? '')}`;
  return item.lastRun ? runKind(item.lastRun) : '';
}

export function itemAge(item: Item) {
  const run = item.lastRun;
  if (item.status === 'running' && run) return clock(Date.now() - Date.parse(run.startedAt));
  if (item.status === 'blocked' && item.block) return short(Date.now() - Date.parse(item.block.at));
  return run ? short(Date.now() - Date.parse(run.endedAt ?? run.startedAt)) : '';
}
// Why it's as it is, or what it waits for: a block's reason, its PR's step.
export function itemWaits(item: Item): string | undefined {
  // A spec being talked over (#772): where it stands, not the last run's step.
  if (item.spec && item.note) return item.note;
  if (item.status === 'blocked') return item.paused ? 'pausado · bloqueado' : (item.block?.reason ?? 'bloqueado');

  return item.status === 'running' ? undefined : item.note;
}

// Its number, and what it waits for or what its last run was. Its PR and
// how GitHub has it are said only when nothing else on the row does.
export function itemSub(item: Item, w: Words): ReactNode {
  const waits = itemWaits(item);
  const pr = item.kind === 'issue' && item.pr && !waits?.includes(`#${item.pr.number}`) ? w.change.ref(item.pr.number) : null;
  const author = item.pr?.author && item.pr.author !== 'ronin-agent' ? `de ${item.pr.author}` : null;
  const run = !waits && item.kind !== 'other' && item.lastRun ? runKind(item.lastRun) : null;
  const closed = item.github && item.github !== 'open' && item.github !== 'draft';

  return (
    <>
      {closed ? <GhIcon kind={item.kind} state={item.github} repo={item.repo} /> : null}
      {[itemRef(item, w), pr, waits ?? run, author].filter(Boolean).join(' · ')}
    </>
  );
}
