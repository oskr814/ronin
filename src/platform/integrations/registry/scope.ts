import type { ConnectionRow, ConnectionStore } from './store.js';

// What a connection's issues are built for, to tell when it changed: the
// repos of the workspaces that use it, or their Linear team or JIRA project.
export async function scopeOf(store: Pick<ConnectionStore, 'repos' | 'linearTeams' | 'jiraProjects'>, row: ConnectionRow): Promise<string> {
  if (row.integration === 'linear') return JSON.stringify(await store.linearTeams(row.id));
  if (row.integration === 'jira') return JSON.stringify(await store.jiraProjects(row.id));
  if (row.integration !== 'github') return '';

  return JSON.stringify(await Promise.all([store.repos(row.id, 'issues'), store.repos(row.id, 'code')]));
}
