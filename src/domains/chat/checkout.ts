import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { agentUsersOn, asAgent, checkoutLease, releaseCheckout, type AgentUser } from '@platform/agents/agent-user.js';
import { openWorkshop, refreshWorkshop, touchWorkshop } from '@platform/agents/workshop.js';
import { leasedCloneAt, resolveCloneRef } from '@platform/git/agent-clones.js';
import { headSha } from '@platform/git/live-checkout.js';
import { copyWorkshop, photoToCopy, type CopyPhoto } from '@platform/git/workshop-copy.js';
import { host } from '@platform/host/host.js';
import { withResourceLock } from '@platform/locks/locks.js';
import { cloneDirFor } from './paths.js';
import type { ChatMode, Conversation } from './types.js';

// The code a session of the chat works with (#1079): a clone of the
// conversation's own, the same for everyone who writes in it, where a turn in
// Preguntar reads and runs any command. On the repo's base; with an open
// branch, a copy of its workshop as it is when the turn starts, unsent commits
// and what a run is writing included. A turn in Cambiar goes in the workshop itself.

export interface ChatFolder {
  dir: string;
  user: AgentUser | null;
}

export interface ChatCheckout extends ChatFolder {
  // The branch's workshop, the one a turn in Cambiar changes (#1079); null without an open branch.
  workshop: ChatFolder | null;
  // The code of a turn up to date: whether it moved.
  refresh(mode: ChatMode): Promise<boolean>;
  // Still in use: the tick's sweep leaves it alone.
  touch(): Promise<void>;
}

// Whether a turn in Preguntar runs any command: as a user of its own, which
// opens neither the workshop nor another run's clone. Without agents' users
// it would run as whoever installed ronin.
export const runsAnything = ({ user }: Pick<ChatCheckout, 'user'>): boolean => user !== null;

const REFRESH_MS = 60_000;

export const baseBranch = (): string => (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');

export async function readyCheckout(conversation: Conversation, branch: string | null): Promise<ChatCheckout> {
  const purpose = `chat ${conversation.id}`;
  const ref = `origin/${branch ?? baseBranch()}`;
  const dir = cloneDirFor(conversation.id);
  // Before the clone: the first one on a branch fetches it.
  const workshop = branch !== null && agentUsersOn() ? await openWorkshop(branch, purpose) : null;
  let user: AgentUser | null = null;
  await whileCloneMoves(conversation.id, 'wait', async () => {
    user = await ownClone(dir, ref, purpose);
  });
  if (workshop && branch !== null) return onBranch(conversation, branch, { dir, user }, workshop);

  const refresh = refresher(dir, user, ref, () => whileCloneMoves(conversation.id, 'wait', () => moveTo(dir, user, ref)));

  return { dir, user, workshop: null, refresh, touch: async () => {} };
}

async function onBranch(conversation: Conversation, branch: string, own: ChatFolder, workshop: ChatFolder): Promise<ChatCheckout> {
  const { dir, user } = workshop;
  const repo = activeRepo().productRepoPath;
  const [from, to] = [
    { dir, user, repo },
    { ...own, repo },
  ];
  const latest = refresher(dir, user, `origin/${branch}`, () => refreshWorkshop(dir, branch, `chat ${conversation.id}`));
  let had: CopyPhoto | null = null;
  // Only when the workshop has something else: a command of someone else's
  // turn may be running in the copy. Another session may also have moved it.
  const copy = async (): Promise<boolean> => {
    const photo = await photoToCopy(from);
    const same = had?.head === photo.head && had.tree === photo.tree;
    if (same && (await headSha(to).catch(() => null)) === photo.head) return false;

    await whileCloneMoves(conversation.id, 'wait', () => copyWorkshop(from, to, photo));
    const moved = had !== null;
    had = photo;

    return moved;
  };
  await copy();

  return {
    ...own,
    workshop: { dir, user },
    refresh: async (mode) => {
      const moved = await latest();

      return mode === 'change' ? moved : copy();
    },
    touch: () => touchWorkshop(dir),
  };
}

// Two people's sessions of a conversation share its clone: one at a time makes it, moves it or takes it away.
export const whileCloneMoves = (conversation: string, mode: 'wait' | 'skip', fn: () => Promise<void>) =>
  withResourceLock(`chat-clone-${conversation}`, mode, fn);

const fetchOrigin = () => host().exec('git', ['fetch', '--quiet', 'origin'], { cwd: activeRepo().productRepoPath });

const gitIn =
  (dir: string, user: AgentUser | null) =>
  (args: string[]): Promise<{ stdout: string; stderr: string }> =>
    host().exec('git', args, user ? asAgent(user, { cwd: dir }) : { cwd: dir });

async function ownClone(dir: string, ref: string, purpose: string): Promise<AgentUser | null> {
  await fetchOrigin();
  const made = await host().fs.exists(join(dir, '.git'));
  const user = made ? await checkoutLease(dir) : null;
  if (made && (user || !agentUsersOn())) {
    await moveTo(dir, user, ref);

    return user;
  }

  // One without its user (cut halfway) isn't trusted: it goes.
  await removeClone(dir);
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  if (agentUsersOn()) return leasedCloneAt(dir, ref, purpose);
  // Without agents' users (a runner installed by hand), a worktree of ronin's own.
  await host().exec('git', ['worktree', 'add', '--detach', dir, ref], { cwd: activeRepo().productRepoPath });

  return null;
}

async function moveTo(dir: string, user: AgentUser | null, ref: string): Promise<void> {
  const git = gitIn(dir, user);
  const repo = activeRepo().productRepoPath;
  // A worktree of ronin's own already has the shared repo's refs.
  if (user) await git(['fetch', '--quiet', '--no-tags', repo, '+refs/remotes/origin/*:refs/remotes/origin/*']);
  await git(['checkout', '--quiet', '--force', '--detach', await resolveCloneRef(git, ref, repo)]);
  // What a command of a turn left there, but not what git ignores (its dependencies).
  if (user) await git(['clean', '--quiet', '-fd']);
}

export async function removeClone(dir: string): Promise<void> {
  await releaseCheckout(dir);
  await host().fs.rm(dir, { recursive: true, force: true });
  // A worktree of ronin's own leaves its entry in the repo.
  await host()
    .exec('git', ['worktree', 'prune'], { cwd: activeRepo().productRepoPath })
    .catch(() => {});
}

function refresher(dir: string, user: AgentUser | null, ref: string, move: () => Promise<unknown>): () => Promise<boolean> {
  let at = Date.now();
  const head = async () => (await gitIn(dir, user)(['rev-parse', 'HEAD'])).stdout.trim();

  return async () => {
    if (Date.now() - at < REFRESH_MS) return false;
    at = Date.now();

    await fetchOrigin();
    const wanted = (await host().exec('git', ['rev-parse', '--verify', `refs/remotes/${ref}`], { cwd: activeRepo().productRepoPath })).stdout.trim();
    const before = await head();
    if (before === wanted) return false;
    await move();

    return (await head()) !== before;
  };
}
