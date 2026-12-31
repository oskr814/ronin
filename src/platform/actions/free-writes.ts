import { DASHBOARD_API } from './catalog/chat/dashboard-api.js';
import { dashboardWrite } from './catalog/chat/dashboard-writes.js';
import { GITHUB } from './catalog/reads.js';
import type { RunScope, ValidAction } from './catalog.js';
import { githubWrite } from './github-write.js';
import { runComment } from './run-writes.js';

// A call to an API that only reads (`github`, `ronin`).
export const onlyReads = (input: object) => (input as { method?: string }).method === 'GET';

// A write by an API's own paths (#1652): the chat's, where someone asked for
// it, and only what each list has (dashboard-writes.ts, github-write.ts). A
// run's is only a comment on its own pull request (run-writes.ts).
export function checkFreeWrite(scope: RunScope, action: ValidAction): void {
  if ((action.name !== GITHUB && action.name !== DASHBOARD_API) || action.input.method === 'GET') return;
  if (!scope.chat) {
    runComment(scope, action.input);

    return;
  }

  const { method, path, body } = action.input;
  if (action.name === GITHUB) githubWrite(method, path, body);
  else dashboardWrite(method, path, body);
}
