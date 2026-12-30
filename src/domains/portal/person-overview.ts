import { z } from 'zod';
import { mailPrefs } from '@domains/access/accounts.js';
import type { PortalUser } from '@domains/access/types.js';
import type { PortalConfig, PortalDeps } from './types.js';
import { grantedApps } from './apps.js';
import { prioritizedToday, startedToday } from './requests.js';
import { unreadUpdates } from '../deploys/novedades/view.js';

// Who they are, for their page.
export async function personOverview(user: PortalUser, config: PortalConfig, deps: PortalDeps) {
  const limit = user.dailyLimit ?? config.dailyLimit;
  // Prioritarios (#430): how many they marked today, of how many.
  const apps = grantedApps(user.grants, await deps.entries());
  // Novedades (#462): how many came out since they last looked.
  const updates = await unreadUpdates(user, apps).catch(() => 0);
  return {
    name: user.name,
    email: user.email,
    apps,
    today: { used: await startedToday(user.id), limit, priorityUsed: await prioritizedToday(user.id), priorityLimit: config.priorityDailyLimit },
    mails: mailPrefs(user),
    updates,
  };
}

// The emails about their requests they want (#461): one switch or more.
export const mailsSchema = z.object({ answer: z.boolean().optional(), updates: z.boolean().optional(), deployed: z.boolean().optional() }).strict();
