import { ActionRefused, type ActionInput } from '@platform/actions/catalog.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import { teamAccess } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import { execInPreview } from '@domains/previews/preview/exec.js';
import { logsOfPreview } from '@domains/previews/preview/logs.js';
import { restartForChat, type RestartAnswer } from '@domains/previews/preview/restart.js';

// `app.exec` in an item's chat: a command in the stack of the item's
// preview, to read or change its data (turn a feature flag on, fix a
// record). The session runs it itself, in the runner, without a card nor a
// row in `chat_actions`: the preview is disposable. The PR is the one the
// page showed (offered.ts in the API), or another one the person names
// (#1667), in a repository they see: each checks who may act there.

export interface PreviewExec {
  // The PR whose preview it is, as the offer names it: owner/repo#51.
  item: string;
  // Who wrote the message it answers.
  by: string;
  input: ActionInput<'app.exec'>;
}

// What it printed (`preview.logs`, #1146), read where it runs too.
export interface PreviewLogs extends Omit<PreviewExec, 'input'> {
  input: ActionInput<'preview.logs'>;
}

interface Named {
  entry: RepoEntry;
  pr: number;
}

// The pull request, and its repository: the conversation's, or another the person sees.
async function named(own: RepoEntry, item: string, by: string): Promise<Named> {
  const at = item.lastIndexOf('#');
  const repo = (item.slice(0, at) || own.productRepo).toLowerCase();
  const pr = Number(item.slice(at + 1));
  const seen = repo === own.productRepo.toLowerCase() ? [own] : await visibleRepos(await teamAccess({ login: by }, await loadRepos()));
  const entry = seen.find((r) => r.productRepo.toLowerCase() === repo);
  // tone: keep, an answer to the agent.
  if (!entry || at < 0 || !Number.isInteger(pr)) throw new ActionRefused('ese pull request no existe, o quien te escribió no lo ve en ronin');

  return { entry, pr };
}

export async function execOnItem(own: RepoEntry, { item, by, input }: PreviewExec): Promise<{ exitCode: number; output: string }> {
  const { entry, pr } = await named(own, item, by);

  return withActiveRepo(entry, () => execInPreview(pr, by, input));
}

export async function logsOnItem(own: RepoEntry, { item, by, input }: PreviewLogs): Promise<{ log: string }> {
  const { entry, pr } = await named(own, item, by);

  return withActiveRepo(entry, () => logsOfPreview(pr, by, input));
}

// Started again (`preview.restart`, #1447). `turn`: the message it answers,
// for a call that waits for the restart an earlier one of it began.
export interface PreviewRestart extends Omit<PreviewExec, 'input'> {
  turn: number | null;
}

export async function restartOnItem(own: RepoEntry, { item, by, turn }: PreviewRestart): Promise<RestartAnswer> {
  const { entry, pr } = await named(own, item, by);

  return withActiveRepo(entry, () => restartForChat(pr, by, turn));
}
