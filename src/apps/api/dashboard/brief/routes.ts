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
import { DEFAULT_AT, getBrief, nextBrief, saveBrief, type Brief } from '@domains/chat/brief/store.js';
import { addMessage, unreadFor } from '@domains/chat/store.js';
import { personFrom } from '@apps/api/dashboard/chat/actions/check.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { decideProposals } from './decide.js';
import { proposalView, type ProposedIssueView } from './propose.js';
import { briefConversation } from './send.js';

// The person's brief of the workspace (#961), under /api/brief:
//   GET   /api/brief             whether it's on, its hour, and the proposed issues still open
//   PATCH /api/brief             { enabled?, at?, dismissed? } only their own
//   POST  /api/brief/proposals   { create, discard } decides the proposed issues, for everyone

export interface BriefView {
  // Whether they may have one: only who acts in a repository of the workspace.
  can: boolean;
  enabled: boolean;
  dismissed: boolean;
  at: string;
  // The day of the next one (YYYY-MM-DD).
  next: string;
  // Where it's written, and whether today's was asked for and there's something to read.
  conversation: string | null;
  today: boolean;
  unread: boolean;
  open: ProposedIssueView[];
}

const MAX_BODY = 4 * 1024;
const changes = z
  .object({
    enabled: z.boolean().optional(),
    dismissed: z.boolean().optional(),
    at: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'La hora va como 08:00.')
      .optional(),
  })
  .strict();
const some = z.array(z.string().uuid()).max(20).default([]);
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

const NONE: BriefView = { can: false, enabled: false, dismissed: false, at: DEFAULT_AT, next: '', conversation: null, today: false, unread: false, open: [] };

async function viewOf(c: Context<DashboardEnv>, { db, workspace, repos, acts }: Place, now = new Date()): Promise<BriefView> {
  if (!acts) return NONE;
  const { login } = c.env.session;
  const brief: Pick<Brief, 'enabled' | 'dismissed' | 'at' | 'conversationId' | 'lastDay' | 'lastAt'> = (await getBrief(db, workspace, login)) ?? {
    enabled: false,
    dismissed: false,
    at: DEFAULT_AT,
    conversationId: null,
    lastDay: null,
    lastAt: null,
  };
  const { day } = wallClock(now, config.timezone);
  // Turned off, its proposals are others' to decide.
  const open = brief.enabled ? (await listProposals(db, workspace, repos)).map((p) => proposalView(p, c.env.access)).filter((p) => p.canDecide) : [];

  return {
    can: true,
    enabled: brief.enabled,
    dismissed: brief.dismissed,
    at: brief.at,
    next: nextBrief(brief, now, config.timezone),
    conversation: brief.conversationId,
    today: brief.lastAt !== null && wallClock(new Date(brief.lastAt), config.timezone).day === day,
    unread: brief.conversationId !== null && (await unreadFor(db, brief.conversationId, login)),
    open,
  };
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
      const was = await getBrief(db, workspace, login);
      const now = new Date();
      const saved = await saveBrief(db, workspace, login, patch, now, config.timezone);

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
    .post('/proposals', onlyJson, jsonBody(MAX_BODY, 'falta la decisión'), body(decision), async (c) =>
      c.json(await decideProposals(getDb(), personFrom(c.env.session, c.env.access), c.req.valid('json'), wake), 200),
    );
}
