import type { Flow } from '../tick/scope.js';

// The flows that what changed on GitHub can move: the periodic queries
// (jobs/watch/) and Actualizar queue a run of only those, for only its pull
// request (handler.ts), and the tick reconciles the rest.

// One that merged or closed: the merged slice is checked off, its stack
// retargeted, its worktree and /preview taken down, and a PR stacked on it
// can auto-merge now. A spec ronin wrote, merged by hand, starts its work
// (#772).
export const PR_CLOSED: Flow[] = ['assign', 'sweeps', 'issues', 'auto-merge'];

// One that moved (#1476): the queries don't say what happened to it, so
// every flow it can move, the sweeps included, which follow the ones linked
// by hand and imported. A push also moves its preview.
export const PR_MOVED: Flow[] = ['assign', 'sweeps', 'issues', 'review', 'auto-merge'];
export const PR_PUSHED: Flow[] = ['previews', ...PR_MOVED];
