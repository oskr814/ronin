import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { onError } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { filesContext } from '../service.js';
import { NO_PR } from './shared.js';

const search = zValidator('query', z.object({ q: z.string().max(100).optional() }));

type Code = Awaited<ReturnType<typeof codeOf>>;

// The people of the team that reviews this repository (Ajustes → its page),
// but for the ones it leaves out. Null without a team, or when it can't be
// read: then there's no team to go by.
async function teamOf(entry: RepoEntry, { code, project }: Code): Promise<string[] | null> {
  const chosen = entry.reviewers;
  if (!chosen || !code.teamMembers) return null;

  try {
    const people = (await code.teamMembers(project, chosen.team)).flatMap((p) => p.login ?? []);

    return people.filter((login) => !chosen.exclude.some((out) => sameLogin(out, login)));
  } catch (error) {
    if (!isIntegrationError(error)) throw error;
    log.error(`${entry.productRepo}: no se pudo leer el equipo ${chosen.team}, se proponen revisores sin él`, error);

    return null;
  }
}

// Whom the review of an item's pull request can be asked of: `knows`, who
// worked on that code, and the first ones that match what's searched. Without
// a search, `team`: the people of the repository's team.
export function reviewersRoutes() {
  return new Hono<DashboardEnv>().onError(onError).get('/:id/reviewers', search, async (c) => {
    const ctx = await filesContext(c.env.access, c.req.param('id'));
    if (!ctx) return c.json(NO_PR, 404);

    const repo = ctx.entry.productRepo;
    const no = refusal(c, c.env.access, repo, 'acciones');
    if (no) return no;

    const code = await codeOf(repo);
    const q = c.req.valid('query').q?.trim() ?? '';
    const [choices, team] = await Promise.all([code.code.reviewerChoices?.(code.change(ctx.prNumber), q), q ? null : teamOf(ctx.entry, code)]);
    const found = choices ?? { knows: [], people: [], teams: [] };
    // Nobody reviews their own.
    const others = (logins: Array<string | undefined>) => logins.filter((login) => !sameLogin(login, ctx.files.author));
    const names = (people: typeof found.people) => others(people.map((p) => p.login));

    return c.json({ knows: names(found.knows), people: names(found.people), teams: found.teams, ...(team ? { team: others(team) } : {}) }, 200);
  });
}
