import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { devicesOf } from '@platform/notify/push/devices.js';
import { pushKeys } from '@platform/notify/push/keys.js';
import { readMember } from '@domains/access/team-store.js';
import { briefsOf } from '@domains/chat/brief/store.js';
import { mailOf } from '@apps/api/dashboard/brief/mail.js';
import type { MailKind, NoticeKind } from './kinds.js';
import type { Quiet } from './quiet.js';
import { choicesOf } from './store.js';
import { teamMailOf } from './team-mail.js';

// What Ajustes → Notificaciones shows (#1197): what they chose, where, and by email.

export interface NoticesView {
  // Null when the installation can't sign them.
  key: string | null;
  kinds: Record<NoticeKind, boolean>;
  detail: boolean;
  quiet: Quiet & { timezone: string };
  devices: Array<{ id: string; name: string; toldAt: string | null }>;
  // Null on their own, without a team and its emails. `brief`: null without a brief turned on.
  // `some`: in some repositories, or only part of them, as it was chosen before.
  mail: { to: string | null; kinds: Record<MailKind, 'on' | 'some' | 'off' | null> } | null;
  // The repositories the team's are of; none on their own.
  repos: Array<{ repo: string; on: boolean }>;
}

async function mailView(db: Db, login: string, mine: string[], entries: RepoEntry[]): Promise<NoticesView['mail']> {
  const [to, member, briefs] = await Promise.all([mailOf(login), readMember(login, db), briefsOf(db, login)]);
  const own = (kind: string) => (mine.includes(kind) ? 'on' : 'off');
  const mailed = briefs.filter((brief) => brief.mail).length;
  const brief = !briefs.length ? null : mailed === briefs.length ? 'on' : mailed ? 'some' : 'off';

  return { to, kinds: { block: own('block'), review: own('review'), brief, ...teamMailOf(member, entries) } };
}

// `entries`: the repositories they see.
export async function viewOf(db: Db, login: string, entries: RepoEntry[]): Promise<NoticesView> {
  const team = install().people === 'many';
  const [keys, choices, devices] = await Promise.all([pushKeys(db), choicesOf(db, login), devicesOf(db, login)]);
  const on = entries.filter((entry) => !choices.reposOff.includes(entry.productRepo));

  return {
    key: keys?.publicKey ?? null,
    kinds: choices.kinds,
    detail: choices.detail,
    quiet: { ...choices.quiet, timezone: config.timezone },
    devices: devices.map(({ id, name, toldAt }) => ({ id, name, toldAt })),
    mail: team ? await mailView(db, login, choices.mail, on) : null,
    repos: team ? entries.map((entry) => ({ repo: entry.productRepo, on: on.includes(entry) })) : [],
  };
}
