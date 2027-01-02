import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { wallClock } from '@platform/config/timezone.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { can } from '@domains/access/team.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { listProposals } from '@domains/chat/brief/proposals.js';
import { removeRules, switchSource } from '@domains/chat/brief/following.js';
import { DEFAULT_AT, getBrief, isUrgent, nextBrief, TASK_EVENT, type Brief } from '@domains/chat/brief/store.js';
import { addMessage, listMessages, unreadFor } from '@domains/chat/store.js';
import { personFrom } from '@apps/api/dashboard/chat/actions/check.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { changeBrief } from './adjust.js';
import { decideProposals } from './decide.js';
import { followingOf, sourcesOf } from './following.js';
import { mailOf, NO_MAIL } from './mail.js';
import { proposalView, type ProposedIssueView } from './propose.js';
import { briefConversation } from './send.js';
import { taskRoutes } from './tasks/routes.js';

// The person's brief of the workspace (#961), under /api/brief:
//   GET   /api/brief             whether it's on, its hour, and the proposed issues still open
//   PATCH /api/brief             { enabled?, at?, dismissed?, urgent?, mail? } only their own
//   GET   /api/brief/following   what they asked of it, and what it looks at
//   DELETE /api/brief/rules/:id  one of the things they asked, taken back
//   POST  /api/brief/sources     { source, on } what it looks at, for everyone: administrators
//   …     /api/brief/tasks       what they ask for at its hour (tasks/routes.ts)
//   POST  /api/brief/proposals   { create, discard } decides the proposed issues, for everyone

export interface BriefView {
  // Whether they may have one: only who acts in a repository of the workspace.
  can: boolean;
  enabled: boolean;
  dismissed: boolean;
  at: string;
  // What's urgent, told during the day; and all of it, also by email.
  urgent: boolean;
  mail: boolean;
  // The day of the next one (YYYY-MM-DD).
  next: string;
  // Where it's written, and whether today's was asked for and there's something to read.
  conversation: string | null;
  today: boolean;
  unread: boolean;
  // What's to read is something urgent, or what a task left, by its name.
  hot: boolean;
  task: string | null;
  open: ProposedIssueView[];
}

const MAX_BODY = 4 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const changes = z
  .object({
    enabled: z.boolean().optional(),
    dismissed: z.boolean().optional(),
    urgent: z.boolean().optional(),
    mail: z.boolean().optional(),
    at: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'La hora va como 08:00.')
      .optional(),
  })
  .strict();
const some = z.array(z.string().uuid()).max(20).default([]);
const source = z.object({ source: z.string().min(1).max(60), on: z.boolean() }).strict();
const decision = z.object({ create: some, discard: some }).strict();

interface Place {
  db: Db;
  workspace: string;
  repos: string[];
  acts: boolean;
}

async function placeOf(c: Context<DashboardEnv>): Promise<Place | null> {
  const db = getDb();
  const slug = c.env.scope?.current;
  const workspace = slug ? await workspaceBySlug(db, slug) : null;
  if (!workspace) return null;
  const repos = (await workspaceRepos(db, workspace.id, c.env.access)).map((e) => e.productRepo);

  return { db, workspace: workspace.id, repos, acts: repos.some((repo) => can(c.env.access, repo, 'acciones')) };
}

const NONE: BriefView = {
  can: false,
  enabled: false,
  dismissed: false,
  at: DEFAULT_AT,
  urgent: true,
  mail: false,
  next: '',
  conversation: null,
  today: false,
  unread: false,
  hot: false,
  task: null,
  open: [],
};

async function viewOf(c: Context<DashboardEnv>, { db, workspace, repos, acts }: Place, now = new Date()): Promise<BriefView> {
  if (!acts) return NONE;
  const { login } = c.env.session;
  const brief: Pick<Brief, 'enabled' | 'dismissed' | 'at' | 'conversationId' | 'lastDay' | 'lastAt' | 'urgent' | 'mail'> = (await getBrief(
    db,
    workspace,
    login,
  )) ?? {
    enabled: false,
    dismissed: false,
    at: DEFAULT_AT,
    conversationId: null,
    lastDay: null,
    lastAt: null,
    urgent: true,
    mail: false,
  };
  const { day } = wallClock(now, config.timezone);
  // Turned off, its proposals are others' to decide.
  const open = brief.enabled ? (await listProposals(db, workspace, repos)).map((p) => proposalView(p, c.env.access)).filter((p) => p.canDecide) : [];

  const unread = brief.conversationId !== null && (await unreadFor(db, brief.conversationId, login));
  const last = unread ? await lastAsked(db, brief.conversationId!, login) : undefined;

  return {
    can: true,
    enabled: brief.enabled,
    dismissed: brief.dismissed,
    at: brief.at,
    urgent: brief.urgent,
    mail: brief.mail,
    next: nextBrief(brief, now, config.timezone),
    conversation: brief.conversationId,
    today: brief.lastAt !== null && wallClock(new Date(brief.lastAt), config.timezone).day === day,
    unread,
    hot: last !== undefined && isUrgent(last),
    task: last?.event?.code === TASK_EVENT ? (last.event.data as { task: { title: string } }).task.title : null,
    open,
  };
}

// The last one asked for: what there is to read answers it.
async function lastAsked(db: Db, conversation: string, login: string) {
  return (await listMessages(db, conversation, login, { limit: 10 })).messages.filter((m) => m.kind === 'person').at(-1);
}

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('es', { weekday: 'long', timeZone: 'UTC' });

const NOT_HERE = { error: 'Aquí no hay un resumen que cambiar: hace falta poder actuar en un repositorio del workspace.' } as const;

export function briefRoutes({ wake }: { wake?: Wake } = {}) {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', async (c) => {
      const place = await placeOf(c);

      return c.json(place ? await viewOf(c, place) : NONE, 200);
    })
    .patch('/', onlyJson, jsonBody(MAX_BODY, 'falta qué se cambia'), body(changes), async (c) => {
      const place = await placeOf(c);
      if (!place?.acts) return c.json(NOT_HERE, 403);
      const { db, workspace } = place;
      const { login } = c.env.session;
      const patch = c.req.valid('json');
      if (patch.mail && !(await mailOf(login))) return c.json({ error: NO_MAIL }, 409);
      const was = await getBrief(db, workspace, login);
      const now = new Date();
      const saved = await changeBrief(db, workspace, login, patch, now);

      // The first time, its conversation says when the first one comes.
      if (patch.enabled && !was?.enabled) {
        const conversation = await briefConversation(db, saved, c.env.access);
        const first = nextBrief(saved, now, config.timezone);
        const when = first === wallClock(now, config.timezone).day ? 'hoy' : `el ${day(first)}`;
        if (conversation)
          await addMessage(db, conversation, {
            kind: 'system',
            text: `Resumen activado. El próximo llega ${when} a las ${saved.at}. Para verlo antes, se puede pedir aquí.`,
            status: 'notice',
            visibleTo: login,
          });
      }

      return c.json(await viewOf(c, place, now), 200);
    })
    .get('/following', async (c) => {
      const place = await placeOf(c);
      if (!place?.acts) return c.json(NOT_HERE, 403);

      return c.json(await followingOf(place.db, place.workspace, place.repos, c.env.session.login, c.env.access.admin), 200);
    })
    .delete('/rules/:id', async (c) => {
      const place = await placeOf(c);
      const id = c.req.param('id');
      if (!place?.acts) return c.json(NOT_HERE, 403);
      const { login } = c.env.session;
      if (UUID.test(id)) await removeRules(place.db, place.workspace, login, [id]);

      return c.json(await followingOf(place.db, place.workspace, place.repos, login, c.env.access.admin), 200);
    })
    .post('/sources', onlyJson, jsonBody(MAX_BODY, 'falta qué se revisa'), body(source), async (c) => {
      const place = await placeOf(c);
      if (!place?.acts) return c.json(NOT_HERE, 403);
      const { db, workspace, repos } = place;
      const { login } = c.env.session;
      const { admin } = c.env.access;
      const asked = c.req.valid('json');
      if (!admin) return c.json({ error: 'Lo cambia un administrador: vale para todo el workspace.' }, 403);
      if (!(await sourcesOf(db, workspace, repos)).some((one) => one.id === asked.source))
        return c.json({ error: 'Eso ya no se revisa en este workspace.' }, 404);
      await switchSource(db, workspace, asked.source, asked.on, login);

      return c.json(await followingOf(db, workspace, repos, login, admin), 200);
    })
    .route('/tasks', taskRoutes())
    .post('/proposals', onlyJson, jsonBody(MAX_BODY, 'falta la decisión'), body(decision), async (c) =>
      c.json(await decideProposals(getDb(), personFrom(c.env.session, c.env.access), c.req.valid('json'), wake), 200),
    );
}
