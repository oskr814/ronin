import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { publishQuietly } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { sees } from '@domains/access/access.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { visibleRepos } from '@domains/access/visible.js';
import { getGroup, retryOrders, startAnyway } from '@domains/model/groups/store.js';
import { projectById, touchOpened, type StoredProject } from '@domains/model/projects/store.js';
import { readProject, type ResolveIssues } from '@domains/model/projects/sync.js';
import { launchOrderWorker } from '@domains/ordering/launch.js';
import { reconcileMs } from '@apps/api/dashboard/items/reconcile.js';
import { MAX_TEXT } from '../items/actions.js';
import { forgetOpen } from '../items/tracker.js';
import { mayAct } from '../items/service/acts.js';
import type { Wake } from '../items/types.js';
import { checkItems, delegateItems, previewOrder, wakeGroup } from './delegate.js';
import { projectPage, waitView } from './page.js';
import { projectViews } from './view.js';

// A project's page (#954), under /api/projects:
//   GET  /:n             the project, with its issues and its description, as last
//                        read; read again from its tracker behind it when the periodic
//                        queries saw something change (#1293), or every now and then
//   POST /:n/refresh     reads it from its tracker now, and answers once it's read (#1617)
// And delegating several of its issues at once (#1146):
//   POST /:n/check       which of them changed in the tracker, and the repos they can go in
//   POST /:n/delegate    delegates them, in a group
//   POST /:n/orders      reads their order before delegating
//   GET  /:n/orders/:g   that order, once it's read
//   POST /:n/retry       the order that couldn't be worked out, again
//   POST /:n/start       starts some without waiting

export const resolveIssues: ResolveIssues = (connectionId) => connectionRegistry().resolve(connectionId, 'issues');

const MAX_ITEMS = 100;
const MAX_BODY = 64 * 1024;
const NO_PROJECT = 'No existe ese proyecto.';
const seen = z
  .array(z.object({ item: z.string().max(200), state: z.string().max(200), assignee: z.string().max(200).nullable() }))
  .min(1, 'Falta qué delegar.')
  .max(MAX_ITEMS, `Se pueden delegar hasta ${MAX_ITEMS} a la vez.`);
const where = {
  items: seen,
  repo: z.string().max(200).optional(),
  // What they say of the order, in their words.
  said: z.string().max(2000).default(''),
};
const asked = z.object({
  ...where,
  base: z.string().max(255).optional(),
  run: z.object({ agent: z.string().max(40), level: z.string().max(20).optional(), model: z.string().max(200).optional() }).optional(),
  text: z.string().max(MAX_TEXT).default(''),
});

const personOf = (c: Context<DashboardEnv>) => ({ session: c.env.session, access: c.env.access });

async function projectOf(c: Context<DashboardEnv>): Promise<StoredProject> {
  const project = await projectById(getDb(), c.req.param('n') ?? '');
  if (!project || !sees(c.env.access, project.repo)) throw new DomainError(NO_PROJECT, { status: 404 });

  return project;
}

// The projects being read again, each once however many ask.
const refreshing = new Set<string>();

// Reads a project from its tracker without anyone waiting, and tells the
// pages that show it (the `tracker` event). One that fails is tried again on
// the next request; one gone from its tracker, the next request doesn't find it.
function refreshProject(project: StoredProject): void {
  if (refreshing.has(project.id)) return;
  refreshing.add(project.id);

  void readProject(getDb(), resolveIssues, project)
    .then(() => publishQuietly(getDb(), { type: 'tracker', repo: project.repo, items: [] }))
    .catch((error: unknown) => log.error(`tablero: no se pudo leer ${project.key ?? project.title} de su tracker; se muestra lo último leído`, error))
    .finally(() => refreshing.delete(project.id));
}

// Actualizar (#1617): now, for who asked to wait for it. The list of what's
// assigned in its tracker is read again too: it may have changed with it.
async function readNow(project: StoredProject): Promise<void> {
  const db = getDb();
  const tracker = (await projectViews(db, [project]))[0]?.trackerName ?? 'el tracker';
  const read = await readProject(db, resolveIssues, project).catch((error: unknown) => {
    log.error(`tablero: no se pudo leer ${project.key ?? project.title} de su tracker; se muestra lo último leído`, error);
    throw new DomainError(`No se pudo leer de ${tracker}. Se muestra lo último leído.`, { status: 502 });
  });
  forgetOpen(project.connectionId);
  await publishQuietly(db, { type: 'tracker', repo: project.repo, items: [] });
  if (!read) throw new DomainError(`Ya no está en ${tracker}.`, { status: 404 });
}

export function projectsRoutes({ wake }: { wake?: Wake } = {}) {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/:n', async (c) => {
      const db = getDb();
      const had = await projectOf(c);

      // Old, what's kept is shown at once and it's read again behind.
      if (had.stale || Date.now() - had.readAt.getTime() > reconcileMs()) refreshProject(had);
      const project = had;
      await touchOpened(db, project.id);
      const followed = Boolean(
        await db.selectFrom('follows').select('item').where('login', '=', c.env.session.login).where('item', '=', `project:${project.id}`).executeTakeFirst(),
      );
      const entry = (await visibleRepos(c.env.access)).find((r) => r.productRepo === project.repo);
      const page = await projectPage(db, { ...project, followed }, entry);
      if (!page) return c.json({ error: NO_PROJECT }, 404);

      return c.json({ project: page }, 200);
    })
    .post('/:n/refresh', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), body(z.object({})), async (c) => {
      await readNow(await projectOf(c));

      return c.json({}, 200);
    })
    .post('/:n/check', onlyJson, jsonBody(MAX_BODY, 'falta qué delegar'), body(z.object({ items: seen, repo: where.repo })), async (c) => {
      const { items, repo } = c.req.valid('json');

      return c.json(await checkItems(personOf(c), resolveIssues, await projectOf(c), items, repo), 200);
    })
    .post('/:n/delegate', onlyJson, jsonBody(MAX_BODY, 'falta qué delegar'), body(asked), async (c) =>
      c.json(await delegateItems(personOf(c), resolveIssues, await projectOf(c), c.req.valid('json'), wake), 200),
    )
    .post('/:n/orders', onlyJson, jsonBody(MAX_BODY, 'falta qué ordenar'), body(z.object(where)), async (c) =>
      c.json(await previewOrder(personOf(c), resolveIssues, await projectOf(c), { ...c.req.valid('json'), text: '' }), 200),
    )
    .get('/:n/orders/:g{[0-9]+}', async (c) => {
      const project = await projectOf(c);
      const group = await getGroup(getDb(), Number(c.req.param('g')));
      if (!group || group.projectId !== project.id || group.by !== c.env.session.login) return c.json({ error: 'No existe ese orden.' }, 404);
      const [view] = await projectViews(getDb(), [project]);
      const itemOf = (id: string) => view?.issues.find((i) => i.key === group.items.find((g) => g.externalId === id)?.key);
      const waits = group.items.flatMap((i) => {
        const issue = itemOf(i.externalId);
        const mine = group.waits.filter((w) => w.issue === i.externalId);

        return issue && mine.length ? [{ item: issue.item, waits: mine.map((w) => waitView(w, view!.workspace, group.by)) }] : [];
      });

      return c.json({ state: group.state, error: group.error, waits }, 200);
    })
    .post('/:n/retry', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), body(z.object({})), async (c) => {
      const project = await projectOf(c);
      mayAct(personOf(c), project.repo);
      for (const number of await retryOrders(getDb(), project.id)) await launchOrderWorker(number);

      return c.json({}, 200);
    })
    .post('/:n/start', onlyJson, jsonBody(MAX_BODY, 'falta cuál'), body(z.object({ items: z.array(z.string().max(200)).min(1).max(MAX_ITEMS) })), async (c) => {
      const project = await projectOf(c);
      mayAct(personOf(c), project.repo);
      const [view] = await projectViews(getDb(), [project]);
      const keys = new Set((view?.issues ?? []).filter((i) => c.req.valid('json').items.includes(i.item)).map((i) => i.key));
      const items = project.children.filter((child) => keys.has(child.key)).map((child) => ({ externalId: child.ref.id, key: child.key }));
      const ids = items.map((i) => i.externalId);
      const repos = await startAnyway(getDb(), project.id, ids, c.env.session.login);
      for (const repo of repos) await wakeGroup({ repo, items }, wake);

      return c.json({}, 200);
    });
}
