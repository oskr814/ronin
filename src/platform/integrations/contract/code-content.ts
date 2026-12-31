import type { ExternalRef, IdentityRef } from './common.js';
import type { ExternalChange, ProjectRef } from './code.js';

// What a change carries and how it's listed (#970): its files with their
// diff, its commits, a file's text at a commit, and the changes of a
// project by state, branch or author. What the dashboard's Archivos and its
// lists read, and the tick's lists of open changes. Reads, with the
// connection's own credential.

export type ChangedFileStatus = 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';

export interface ChangedFile {
  path: string;
  // Where a renamed or copied file was.
  previousPath?: string;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  // The unified diff's hunks (from the first `@@`). Absent for a binary
  // file, or one too big for the integration to give.
  patch?: string;
}

export interface ChangeFiles {
  // The commits the diff is between: the change's head and its base.
  headSha: string;
  baseSha: string;
  // Who opened the change, as getChange says.
  author: IdentityRef | null;
  files: ChangedFile[];
  // The integration lists only so many (GitHub, 3000): there are more.
  truncated: boolean;
}

export interface ChangeCommit {
  sha: string;
  // The message's first line.
  subject: string;
  // The account that wrote it, when the integration knows it.
  author: IdentityRef | null;
  // The name the commit carries, for one without an account.
  authorName: string;
  at: Date | null;
}

// Which changes listChanges brings. Without `state`, the open ones.
export interface ChangeFilter {
  state?: 'open' | 'closed' | 'merged' | 'all';
  // Only the ones with these numbers, in any state; one that isn't a change
  // of the project is left out. The rest of the filter doesn't count.
  numbers?: number[];
  // Only those that merge into this branch.
  base?: string;
  // Only the one(s) of this branch, or of the branches that start like this.
  branch?: string;
  branchPrefix?: string;
  // Only those whose branch passes this test: ronin's branches, also the
  // ones the repository's rules renamed (#991).
  branchMatch?: (branch: string) => boolean;
  // Only those opened by this account.
  author?: IdentityRef;
  // At most this many, the last changed first (default 100).
  first?: number;
}

// A change as listChanges gives it: what getChange says, and what a list
// shows besides.
export interface ListedChange extends ExternalChange {
  // The keys of the works it closes in this same host (owner/repo#3): its
  // «Closes #3», or what a person linked by hand.
  closes: string[];
  // The commit its merge left on the base; null until it merges.
  mergeCommitSha: string | null;
  // Whose review an open one still waits for, and since when. Empty where
  // the integration doesn't say it.
  reviewRequests: ReviewRequest[];
}

export interface ReviewRequest {
  // null: a team, which a list doesn't name.
  who: IdentityRef | null;
  // null when it was asked too long ago to be in what the list reads.
  at: Date | null;
}

// What a change says of itself (#1292): enough to tell which issue it's of,
// without its checks or its reviews, so thousands can be read.
export interface ChangeText {
  number: number;
  title: string;
  body: string;
  branch: string;
  url: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  headSha: string;
  author: IdentityRef | null;
  createdAt: Date;
  updatedAt: Date;
  // As ListedChange's.
  closes: string[];
}

export interface ChangeTextsOptions {
  first: number;
  since?: Date;
  // `ended`: closed or merged.
  state?: 'open' | 'ended';
}

export interface ChangeTexts {
  changes: ChangeText[];
  // There are older ones than `first`.
  more: boolean;
}

export interface TreeFile {
  path: string;
  // In bytes; null where the integration doesn't say it.
  size: number | null;
}

export interface FileTree {
  files: TreeFile[];
  // There are more than the integration gives at once.
  more: boolean;
}

// How a raw read comes back: the host's JSON, a diff, or the text itself.
export type RawFormat = 'json' | 'diff' | 'raw';

export interface RawWrite {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

export interface ChangeContent {
  // The changes of a project, the last changed first.
  listChanges(project: ProjectRef, filter?: ChangeFilter): Promise<ListedChange[]>;
  // What every change of a project says of itself, the last changed first: up
  // to `first`, only those changed since `since`, and in any state unless
  // `state` asks for the open or the ended ones.
  changeTexts(project: ProjectRef, opts: ChangeTextsOptions): Promise<ChangeTexts>;
  // Its files as its diff shows them, between its base and its head.
  changeFiles(ref: ExternalRef): Promise<ChangeFiles>;
  // Its commits, the oldest first (GitHub gives up to 250).
  changeCommits(ref: ExternalRef): Promise<ChangeCommit[]>;
  // What one commit changed, against its parent.
  commitFiles(project: ProjectRef, sha: string): Promise<ChangedFile[]>;
  // What changed from one commit to a later one (#955): the diff between
  // them, as a change's files are between its base and its head.
  compareFiles(project: ProjectRef, from: string, to: string): Promise<ChangedFile[]>;
  // A file's text at a commit, for the lines around a hunk. not_found when
  // it isn't there at that commit.
  fileAt(project: ProjectRef, sha: string, path: string): Promise<string>;
  // Every file of the project at a commit (#1146), without its folders nor its
  // submodules. not_found when the commit isn't there.
  treeAt(project: ProjectRef, sha: string): Promise<FileTree>;
  // The host's own API, read only, under the project: `path` is what follows it
  // (`/pulls/27/files?page=2`), already checked (platform/actions/github-path.ts).
  // Only a host whose API agents know by heart has it.
  readRaw?(project: ProjectRef, path: string, as: RawFormat): Promise<string>;
  // The same API, written as a person: a path already checked too
  // (platform/actions/github-write.ts). What it answers, in JSON.
  writeRaw?(project: ProjectRef, write: RawWrite, as: IdentityRef): Promise<unknown>;
}
