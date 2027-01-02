import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { can } from '@domains/access/team.js';
import { rulesOf } from '@domains/chat/brief/following.js';
import { urgentText } from '@domains/chat/brief/prompt.js';
import { noteNotices, toldLately, untold } from '@domains/chat/brief/signals.js';
import { enabledBriefs, URGENT_EVENT, urgentHours, type Brief } from '@domains/chat/brief/store.js';
import { wallClock } from '@platform/config/timezone.js';
import { hasQueued } from '@domains/chat/store.js';
import { personOf } from '@apps/api/dashboard/chat/actions/check.js';
import { workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { askBrief, briefConversation } from '../send.js';
import { LOOK, lookAt, type LookDeps } from './look.js';

// Something urgent during the day (#961): a look without an agent every few
// minutes, in the workspaces where somebody wants it, and only for what it
// finds, a turn of the chat of each one who sees that repository.

const LOOK_EVERY_MS = 5 * 60_000;
// More than this in a day stops being a notice: the rest waits for the morning.
const MOST = 3;
// What a brief just asked for has read by itself.
const COVERED_MS = 15 * 60_000;

const looked = new Map<string, number>();

async function tell(db: Db, brief: Brief): Promise<boolean> {
  const { access } = await personOf(brief.login);
  const entries = await workspaceRepos(db, brief.workspaceId, access);
  const repos = entries.map((e) => e.productRepo).filter((repo) => can(access, repo, 'acciones'));
  const after = brief.lastAt ? new Date(Date.parse(brief.lastAt) + COVERED_MS) : null;
  const signals = await untold(db, brief.workspaceId, brief.login, repos, after);
  if (!signals.length || (await toldLately(db, brief.workspaceId, brief.login)) >= MOST) return false;

  const conversation = await briefConversation(db, brief, access);
  // With something still unanswered, in the next pass.
  if (!conversation || (await hasQueued(db, conversation.id, brief.login))) return false;

  await noteNotices(
    db,
    brief.login,
    signals.map((s) => s.id),
  );
  const rules = await rulesOf(db, brief.workspaceId, brief.login);
  const { day } = wallClock(new Date(), config.timezone);
  await askBrief(db, brief, conversation, { code: URGENT_EVENT, data: { day } }, urgentText({ signals, rules }));

  return true;
}

export async function scheduleUrgent(db: Db, now = new Date(), deps: LookDeps = LOOK): Promise<string[]> {
  const wanted = (await enabledBriefs(db)).filter((brief) => brief.urgent && urgentHours(brief, now, config.timezone));
  const told: string[] = [];
  for (const workspaceId of new Set(wanted.map((brief) => brief.workspaceId))) {
    if (now.getTime() - (looked.get(workspaceId) ?? 0) >= LOOK_EVERY_MS) {
      looked.set(workspaceId, now.getTime());
      const rows = await db.selectFrom('projects').select('repo').where('workspace_id', '=', workspaceId).where('archived_at', 'is', null).execute();
      await lookAt(
        db,
        workspaceId,
        rows.map((row) => row.repo),
        deps,
        now.getTime(),
      );
    }
    for (const brief of wanted.filter((one) => one.workspaceId === workspaceId))
      try {
        if (await tell(db, brief)) told.push(brief.login);
      } catch (error) {
        log.error(`planificador: no se pudo pedir el aviso urgente de ${brief.login}`, error);
      }
  }
  if (told.length) log.info(`planificador: aviso urgente pedido para ${told.join(', ')}`);

  return told;
}

// For the tests, which look more than once.
export const forgetLooks = () => looked.clear();
