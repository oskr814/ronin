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
import { membersOf, peopleOf, teamsOf } from '../reviewer-lists.js';
import { filesContext } from '../service.js';
import { NO_PR } from './shared.js';

const search = zValidator('query', z.object({ q: z.string().max(100).optional() }));

type Code = Awaited<ReturnType<typeof codeOf>>;

// Fewer letters match half the organization: only what's kept is searched.
const LEAST_TEXT = 2;

// What the integration couldn't say for now, without which the rest still
// serves: `until`, when it answers again.
interface Told<T> {
  value: T;
  until?: Date;
}

async function unlessLimited<T>(read: Promise<T> | undefined, without: T): Promise<Told<T>> {
  try {
    return { value: (await read) ?? without };
  } catch (error) {
    if (!isIntegrationError(error, 'rate_limited')) throw error;

    return { value: without, until: error.resetAt ?? new Date(Date.now() + 60_000) };
  }
}

// The people of the team that reviews this repository (Ajustes → its page),
// but for the ones it leaves out. Null without a team, or when it can't be
// read: then there's no team to go by.
async function teamOf(entry: RepoEntry, code: Code): Promise<string[] | null> {
  const chosen = entry.reviewers;
  if (!chosen) return null;

  try {
    const people = await membersOf(entry.productRepo, code, chosen.team);

    return people?.filter((login) => !chosen.exclude.some((out) => sameLogin(out, login))) ?? null;
  } catch (error) {
    if (!isIntegrationError(error)) throw error;
    log.error(`${entry.productRepo}: no se pudo leer el equipo ${chosen.team}, se proponen revisores sin él`, error);

    return null;
  }
}

const matches = (text: string, q: string) => text.toLowerCase().includes(q.toLowerCase());

// Who matches: of the ones kept and, with enough of a name, of everybody.
async function peopleFor(repo: string, code: Code, q: string): Promise<Told<string[]>> {
  const known = await unlessLimited(peopleOf(repo, code), []);
  if (!q) return known;

  const near = known.value.filter((login) => matches(login, q));
  if (q.length < LEAST_TEXT) return { value: near };

  const found = await unlessLimited(code.code.findReviewers?.(code.project, q), []);
  const logins = found.value.flatMap((p) => p.login ?? []);

  return { ...found, value: found.until ? near : logins };
}

// Whom the review of an item's pull request can be asked of: `knows`, who
// worked on that code, and who matches what's searched. Without a search,
// `team`: the people of the repository's team. With GitHub's limit hit, what's
// kept of them, and `limitedUntil`.
export function reviewersRoutes() {
  return new Hono<DashboardEnv>().onError(onError).get('/:id/reviewers', search, async (c) => {
    const ctx = await filesContext(c.env.access, c.req.param('id'));
    if (!ctx) return c.json(NO_PR, 404);

    const repo = ctx.entry.productRepo;
    const no = refusal(c, c.env.access, repo, 'acciones');
    if (no) return no;

    const code = await codeOf(repo);
    const q = c.req.valid('query').q?.trim() ?? '';
    const [knows, people, teams, team] = await Promise.all([
      unlessLimited(q ? undefined : code.code.suggestedReviewers?.(code.change(ctx.prNumber)), []),
      peopleFor(repo, code, q),
      unlessLimited(teamsOf(repo, code), []),
      q ? null : teamOf(ctx.entry, code),
    ]);

    // Nobody reviews their own.
    const others = (logins: string[]) => logins.filter((login) => !sameLogin(login, ctx.files.author));
    const until = [knows, people, teams].flatMap((told) => told.until ?? []).sort((a, b) => b.getTime() - a.getTime())[0];

    return c.json(
      {
        knows: others(knows.value.flatMap((p) => p.login ?? [])),
        people: others(people.value),
        teams: teams.value.filter((t) => matches(`${t.slug} ${t.name}`, q)).map((t) => t.slug),
        ...(team ? { team: others(team) } : {}),
        ...(until ? { limitedUntil: until.toISOString() } : {}),
      },
      200,
    );
  });
}
