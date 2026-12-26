// The query of one workspace's (#501, workspaces): null, the only one there is.
export const keyOf = (workspace: string | null) => ['settings', 'integrations', workspace ?? ''];
// Asking the integrations whether they answer, behind the page: which ones
// (`only`, those of the page open). It says nothing: what they answered comes with the next read.
export const checkKeyOf = (workspace: string | null, only: CheckedIntegration | null) => ['settings', 'integrations-check', workspace ?? '', only];
export type CheckedIntegration = 'github' | 'linear' | 'jira';
// The workspace's own page shows GitHub's answer on its card; Claude's, Codex's and the rest show none.
export const checkedOnPage = (page: string | null | undefined): CheckedIntegration | null =>
  !page ? 'github' : page === 'github' || page === 'linear' || page === 'jira' ? page : null;
// Not checked yet, it's taken as working: a problem shows if there is one.
export const works = (c: { credential: boolean; check: { ok: boolean } | null } | null | undefined): boolean => Boolean(c?.credential && c.check?.ok !== false);
export const queryOf = (workspace: string | null) => ({ query: workspace ? { workspace } : {} });
