import { distrustDetails, expireDetails, expireWorkDetails } from './detail.js';
import { expireFiles, expireReviewsOf } from './files.js';
import { expireCommits } from './commits.js';
import { distrustGithub, expireGithub, forgetGithub, mergedOnGithub } from './github.js';
import { rereadGithub } from './github-moved.js';
import { expireOpen, forgetOpen } from './tracker.js';
import { forgetReadiness } from './service/snapshot.js';
import type { LiveEvent } from '@platform/events/bus.js';
import { onChange } from '@platform/events/changes.js';

// After a write (#368), what it changed is read again right away instead of
// dropped: the item's page and its PR's files, which the person's next
// request waits for (they expect to see what they did). The repo, for the
// sidebar, is only read again: it keeps serving the last read meanwhile (it
// never waits for a whole read of the repo).
export function expireItem(repo: string, numbers: number[], { files = true } = {}): void {
  for (const n of numbers) {
    expireDetails(repo, n, { wait: true });
    if (files) {
      expireFiles(repo, n, { wait: true });
      expireCommits(repo, n);
    }
  }
}

// What the event bus says changed (#641), on the same caches, so the page
// that hears of it reads what it left and not the read from before:
//
// - `command` that ended (done or failed): what the run left on its issue
//   or PR (a push that solved the conflicts, a comment). In both modes:
//   the runner is another process in a team's.
// - `github`: what the periodic queries saw change in a repo (jobs/watch/,
//   #1293), with the numbers they could tell.
//   `merged`: ronin just merged them.
// - `tracker`: the issues that changed in Linear or JIRA, by their id here.
// - `pr-changes`: the companion's changes, a push when they're sent.
//
// The page reads again on the same event (shell/state.ts, listenLive); the
// request waits for the read this starts.
export function applyLiveEvent(event: LiveEvent): void {
  // The events were cut for a while: what changed meanwhile nobody said.
  if (event.type === 'reconnected') {
    distrustGithub();
    distrustDetails();
    return;
  }
  const repo = event.repo;
  if (!repo) return;
  // The changes asked of a PR's companion moved (#1028): one sent pushed,
  // and the PR's commits and files are read again. The page asks for them
  // on this same event, and waits for that read: not the one from before.
  if (event.type === 'pr-changes' && typeof event.number === 'number') {
    expireFiles(repo, event.number, { wait: true });
    expireCommits(repo, event.number);
    return;
  }
  // What changed in Linear or JIRA (#1293): the pages of those issues, and
  // the ones nobody delegated yet.
  if (event.type === 'tracker') {
    for (const item of Array.isArray(event.items) ? event.items : []) if (typeof item === 'string') expireWorkDetails(item);
    expireOpen();
    return;
  }
  const ended = event.type === 'command' && (event.status === 'done' || event.status === 'failed');
  if (!ended && event.type !== 'github') return;

  const listed = event.type === 'github' ? event.numbers : [event.number];
  const numbers = (Array.isArray(listed) ? listed : []).filter((n): n is number => typeof n === 'number');
  if (event.type === 'github' && event.merged === true) mergedOnGithub(repo, numbers);
  rereadGithub(repo, numbers);
  expireItem(repo, numbers);
  // A review may have come in: everyone's own on it, too.
  if (event.type === 'github') for (const n of numbers) expireReviewsOf(repo, n);
}

// What another domain changed, on the caches of the tablero (#832): the
// workspaces, on what the installation is ready for; a repo, on its sidebar.
onChange((change) => {
  if (change.type === 'workspaces') {
    forgetReadiness();
    forgetOpen();
  } else if (change.forget) forgetGithub(change.repo);
  else expireGithub(change.repo, { wait: change.wait });
});
