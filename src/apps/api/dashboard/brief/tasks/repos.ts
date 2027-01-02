import type { Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import type { BriefTask } from '@domains/chat/brief/tasks.js';
import { personOf } from '@apps/api/dashboard/chat/actions/check.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';

// Where it looks, of what the person sees now: none, without access to its own.
export async function reposOf(db: Db, task: Pick<BriefTask, 'workspaceId' | 'login' | 'repo'>): Promise<string[]> {
  const { access } = await personOf(task.login);
  const may = (await workspaceRepos(db, task.workspaceId, access)).map((e) => e.productRepo).filter((repo) => can(access, repo, 'acciones'));

  return task.repo === null ? may : may.filter((repo) => repo === task.repo);
}
