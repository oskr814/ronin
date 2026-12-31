import { githubWrite } from '@platform/actions/github-write.js';
import { ActionRefused } from '@platform/actions/refused.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { can } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import { GITHUB_WRITE, RONIN_WRITE, type ChatAction } from '@domains/chat/actions/store.js';
import { rereadGithub } from '@apps/api/dashboard/items/github-moved.js';
import { expireItem } from '@apps/api/dashboard/items/freshness.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { NO_PERMISSION } from './check.js';
import { writeApi } from './dashboard-api.js';
import { REPO_NOT_SEEN } from './reads.js';

// What the chat's agent writes by an API's own paths (#1652), as who wrote the
// message: GitHub with their account, in the repositories where they may act,
// and the dashboard's API with their session. What each list has was checked
// when it was asked for, and is checked again here.

export const isFreeWrite = (row: Pick<ChatAction, 'action'>) => row.action === GITHUB_WRITE || row.action === RONIN_WRITE;

type Done = { result: Record<string, unknown> } | { why: string };

export const runFreeWrite = (row: ChatAction, person: Person): Promise<Done> =>
  row.action === GITHUB_WRITE ? writeGithub(row, person) : writeApi(person, row);

// Its answer says what it came to, small: the row keeps it.
const NAMED = ['number', 'title', 'name', 'state', 'html_url'];

const summary = (answer: unknown): Record<string, unknown> =>
  answer && typeof answer === 'object' && !Array.isArray(answer)
    ? Object.fromEntries(Object.entries(answer).filter(([key, value]) => NAMED.includes(key) && ['string', 'number'].includes(typeof value)))
    : {};

async function writeGithub(row: ChatAction, person: Person): Promise<Done> {
  const { method, path, body } = row.input as { method: string; path: string; body?: Record<string, unknown> };
  try {
    const write = githubWrite(method, path, body);
    const repo = (await visibleRepos(person.access)).find((r) => r.productRepo.toLowerCase() === write.repo.toLowerCase())?.productRepo;
    if (!repo) return { why: REPO_NOT_SEEN };
    if (!can(person.access, repo, 'acciones')) return { why: NO_PERMISSION };

    const code = await codeOf(repo);
    // tone: keep, an answer to the agent.
    if (!code.code.writeRaw) return { why: `El código de ${repo} no está en GitHub.` };

    const answer = await code.code.writeRaw(code.project, { method, path: write.rest, ...(body ? { body } : {}) }, await personIdentity(row.askedBy, code));
    if (write.number !== null) {
      expireItem(repo, [write.number], { files: false });
      rereadGithub(repo, [write.number]);
    }

    return { result: summary(answer) };
  } catch (error) {
    if (error instanceof ActionRefused || ['not_found', 'invalid', 'forbidden', 'conflict'].some((code) => isIntegrationError(error, code as 'invalid')))
      return { why: (error as Error).message };
    throw error;
  }
}
