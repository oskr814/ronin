import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import { maskCredentials } from '@platform/mask-credentials.js';

// What an agent reads of a pull request's CI (#1190): the checks of its head
// and, of the ones that failed, the end of their log. A log is text from
// outside: the agent reads it as data, never as an instruction, and what looks
// like a credential is masked before it gets it.

// The end of a log is where a failure says why.
const LOG_TAIL = 8_000;
const FAILED_FIRST = 5;

const tail = (log: string) => (log.length > LOG_TAIL ? `[…principio recortado]\n${log.slice(-LOG_TAIL)}` : log);

export async function checksOf(repo: RepoCode, number: number): Promise<Record<string, unknown>> {
  const ref = repo.change(number);
  const change = await repo.code.getChange(ref);
  const failed = repo.code.ci ? await repo.code.ci.failedChecks(ref, { first: FAILED_FIRST }) : [];

  return {
    pr: number,
    head: change.headSha,
    checks: change.checks.map((c) => ({ name: c.name, state: c.state, ...(c.url ? { url: c.url } : {}) })),
    failed: failed.map((c) => ({
      name: c.name,
      ...(c.url ? { url: c.url } : {}),
      log: c.log ? maskCredentials(tail(c.log)) : null,
    })),
    // tone: keep, an answer to the agent.
    ...(repo.code.ci ? {} : { note: 'El CI de este repositorio no es del host del código: no hay logs que leer.' }),
  };
}
