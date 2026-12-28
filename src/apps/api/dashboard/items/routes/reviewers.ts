import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { onError } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { filesContext } from '../service.js';
import { NO_PR } from './shared.js';

const search = zValidator('query', z.object({ q: z.string().max(100).optional() }));

// Whom the review of an item's pull request can be asked of: `knows`, who
// worked on that code, and the first ones that match what's searched.
export function reviewersRoutes() {
  return new Hono<DashboardEnv>().onError(onError).get('/:id/reviewers', search, async (c) => {
    const ctx = await filesContext(c.env.access, c.req.param('id'));
    if (!ctx) return c.json(NO_PR, 404);

    const repo = ctx.entry.productRepo;
    const no = refusal(c, c.env.access, repo, 'acciones');
    if (no) return no;

    const code = await codeOf(repo);
    const found = (await code.code.reviewerChoices?.(code.change(ctx.prNumber), c.req.valid('query').q?.trim() ?? '')) ?? { knows: [], people: [], teams: [] };
    // Nobody reviews their own.
    const names = (people: typeof found.people) => people.map((p) => p.login).filter((login) => !sameLogin(login, ctx.files.author));

    return c.json({ knows: names(found.knows), people: names(found.people), teams: found.teams }, 200);
  });
}
