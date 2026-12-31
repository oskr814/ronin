import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { getDb } from '@platform/db/db.js';
import { onError } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { findItem } from './chat/actions/delegate.js';
import { readFindings } from './chat/actions/findings.js';
import { pageActions } from './chat/actions/page.js';
import { readPlan } from './chat/actions/plan-change.js';
import { readPreview } from './chat/actions/preview-read.js';
import { readProject } from './chat/actions/read-project.js';
import { NOT_SEEN, readFiles, readRepos, searchIssues, type Read } from './chat/actions/reads.js';
import { readRuns } from './chat/actions/records.js';
import { readModels } from './chat/actions/run-models.js';
import { attentionFor } from './chat/attention.js';
import type { Person } from './items/service/acts.js';

// What the dashboard says in several calls, or only draws, in one read
// (#1652), under /api/read: what an agent of the chat asks for with
// `ronin-act ronin` (chat/actions/dashboard-api.ts). With the session's
// access, as every route. Nothing here writes.

const personOf = (c: Context<DashboardEnv>): Person => ({ session: c.env.session, access: c.env.access });

const answer = (c: Context<DashboardEnv>, read: Read) => ('why' in read ? c.json({ error: read.why }, 404) : c.json(read.result, 200));

const item = z.string().trim().min(1).max(300);
const repo = z.string().trim().max(200);
const query = <T extends z.ZodRawShape>(shape: T) =>
  zValidator('query', z.object(shape), (checked, c) => {
    if (!checked.success) return c.json({ error: checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400);
  });

// What names an item, as people write it, and the repository its page is in.
async function onItem(c: Context<DashboardEnv>, given: string, read: (row: { item: string; repo: string }) => Promise<Read>) {
  const found = await findItem(getDb(), given, personOf(c));

  return found ? answer(c, await read(found)) : c.json({ error: NOT_SEEN }, 404);
}

export function readsRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/repos', async (c) => answer(c, await readRepos(personOf(c))))
    .get('/files', query({ repo, path: z.string().max(300).optional(), search: z.string().trim().min(2).max(200).optional() }), async (c) =>
      answer(c, await readFiles(personOf(c), c.req.valid('query'))),
    )
    .get('/issues', query({ repo, q: z.string().trim().min(2).max(200) }), async (c) => {
      const { repo: where, q } = c.req.valid('query');

      return answer(c, await searchIssues(personOf(c), q, where));
    })
    .get('/page', query({ item }), (c) => onItem(c, c.req.valid('query').item, (row) => pageActions(personOf(c), row)))
    .get('/preview', query({ item }), (c) => onItem(c, c.req.valid('query').item, (row) => readPreview(getDb(), personOf(c), row)))
    .get('/findings', query({ item }), (c) => onItem(c, c.req.valid('query').item, (row) => readFindings(personOf(c), row.item)))
    .get('/runs', query({ item, run: z.string().trim().max(120).optional() }), (c) =>
      onItem(c, c.req.valid('query').item, (row) => readRuns(personOf(c), row.item, c.req.valid('query').run)),
    )
    .get('/plan', query({ item }), (c) => onItem(c, c.req.valid('query').item, (row) => readPlan(row, personOf(c))))
    .get('/projects/:n{[0-9]{1,15}}', async (c) => answer(c, await readProject(personOf(c), c.req.param('n'))))
    .get('/models', query({ repo }), async (c) => answer(c, await readModels(personOf(c), c.req.valid('query').repo)))
    .get('/attention', async (c) => {
      const seen = c.env.access.repos.map((r) => r.repo);

      return c.json({ attention: await attentionFor(c.env.access, c.env.session.login, seen) }, 200);
    });
}
