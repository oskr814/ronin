import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getDb, type Db } from '@platform/db/db.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { can } from '@domains/access/team.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { getBrief } from '@domains/chat/brief/store.js';
import { dropTask, lastRuns, tasksOf, TELLS, type BriefTask } from '@domains/chat/brief/tasks.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { mailOf } from '../mail.js';
import { changeTask, makeTask, runNow, theirs, type Changed } from './change.js';
import { taskPage, taskView, type TasksView } from './view.js';

// The person's own tasks in the workspace (#961), under /api/brief/tasks:
//   GET    /          all of them, and where one can look
//   POST   /          a new one
//   GET    /:id       one, with its last runs
//   PATCH  /:id       changed, paused or resumed
//   DELETE /:id       taken out, with its runs
//   POST   /:id/run   done now

const MAX_BODY = 8 * 1024;
const fields = {
  title: z.string().trim().min(1, 'Falta el nombre.').max(80),
  ask: z.string().trim().min(1, 'Falta qué hacer.').max(4_000),
  days: z.array(z.number().int().min(1).max(7)).min(1, 'Falta algún día.').max(7),
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'La hora va como 08:00.'),
  repo: z.string().max(200).nullable(),
  proposes: z.boolean(),
  tell: z.enum(TELLS),
  mail: z.boolean(),
  enabled: z.boolean(),
};
const made = z.object(fields).strict();
const changed = made.partial();

interface Place {
  db: Db;
  workspace: string;
  login: string;
  // Those they act in.
  repos: string[];
}

const NOT_HERE = { error: 'Hace falta poder actuar en un repositorio del workspace.' } as const;
const GONE = { error: 'Esa tarea ya no existe.' } as const;

async function placeOf(c: Context<DashboardEnv>): Promise<Place | null> {
  const db = getDb();
  const slug = c.env.scope?.current;
  const workspace = slug ? await workspaceBySlug(db, slug) : null;
  if (!workspace) return null;
  const repos = (await workspaceRepos(db, workspace.id, c.env.access)).map((e) => e.productRepo).filter((repo) => can(c.env.access, repo, 'acciones'));

  return repos.length ? { db, workspace: workspace.id, login: c.env.session.login, repos } : null;
}

async function pageOf({ db, workspace, login }: Place, task: BriefTask) {
  return taskPage(db, task, (await getBrief(db, workspace, login))?.conversationId ?? null);
}

export function taskRoutes() {
  const answer = async (c: Context<DashboardEnv>, place: Place, done: Changed) =>
    'error' in done ? c.json({ error: done.error }, done.status) : c.json(await pageOf(place, done.task), 200);

  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', async (c) => {
      const place = await placeOf(c);
      if (!place) return c.json(NOT_HERE, 403);
      const tasks = await tasksOf(place.db, place.workspace, place.login);
      const last = await lastRuns(
        place.db,
        tasks.map((task) => task.id),
      );
      const view: TasksView = { tasks: tasks.map((task) => taskView(task, last.get(task.id))), repos: place.repos, mailTo: await mailOf(place.login) };

      return c.json(view, 200);
    })
    .post('/', onlyJson, jsonBody(MAX_BODY, 'falta la tarea'), body(made), async (c) => {
      const place = await placeOf(c);
      if (!place) return c.json(NOT_HERE, 403);

      return answer(c, place, await makeTask(place.db, place.workspace, place.login, place.repos, c.req.valid('json')));
    })
    .get('/:id', async (c) => {
      const place = await placeOf(c);
      const task = place && (await theirs(place.db, place.workspace, place.login, c.req.param('id')));

      return task ? c.json(await pageOf(place, task), 200) : c.json(GONE, 404);
    })
    .patch('/:id', onlyJson, jsonBody(MAX_BODY, 'falta qué se cambia'), body(changed), async (c) => {
      const place = await placeOf(c);
      const task = place && (await theirs(place.db, place.workspace, place.login, c.req.param('id')));
      if (!task) return c.json(GONE, 404);

      return answer(c, place, await changeTask(place.db, task, place.repos, c.req.valid('json')));
    })
    .delete('/:id', async (c) => {
      const place = await placeOf(c);
      const task = place && (await theirs(place.db, place.workspace, place.login, c.req.param('id')));
      if (task) await dropTask(place.db, task.id);

      return c.json({ ok: true }, 200);
    })
    .post('/:id/run', async (c) => {
      const place = await placeOf(c);
      const task = place && (await theirs(place.db, place.workspace, place.login, c.req.param('id')));
      if (!task) return c.json(GONE, 404);
      if (!(await runNow(place.db, task))) return c.json({ error: 'Ya está en curso.' }, 409);

      return c.json(await pageOf(place, task), 200);
    });
}
