import { z } from 'zod';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { readMember } from '@domains/access/team-store.js';
import { briefsOf } from '@domains/chat/brief/store.js';
import { changeBrief } from '@apps/api/dashboard/brief/adjust.js';
import { mailOf, NO_MAIL } from '@apps/api/dashboard/brief/mail.js';
import { isTeamKind, mailKind, noticeKind, type MailKind } from './kinds.js';
import { chooseDetail, chooseKind, chooseOwnMail, chooseQuiet, chooseRepo, choicesOf } from './store.js';
import { chooseMailRepo, chooseTeamMail } from './team-mail.js';

// What a person changes of their notices (#1197), one thing at a time.

const hour = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Falta la hora.');
export const change = z.union([
  z.object({ kind: noticeKind, on: z.boolean() }).strict(),
  z.object({ mail: mailKind, on: z.boolean() }).strict(),
  z.object({ repo: z.string().max(200), on: z.boolean() }).strict(),
  z.object({ detail: z.boolean() }).strict(),
  z.object({ quiet: z.object({ on: z.boolean(), from: hour, to: hour, weekend: z.boolean() }).partial().strict() }).strict(),
]);
export type Change = z.infer<typeof change>;

async function changeMail(db: Db, login: string, kind: MailKind, on: boolean, entries: RepoEntry[]): Promise<string | null> {
  if (on && !(await mailOf(login))) return NO_MAIL;

  if (kind === 'brief') {
    for (const brief of await briefsOf(db, login)) if (brief.mail !== on) await changeBrief(db, brief.workspaceId, login, { mail: on });
  } else if (isTeamKind(kind)) {
    const { reposOff } = await choicesOf(db, login);
    await chooseTeamMail(
      login,
      entries.filter((entry) => !reposOff.includes(entry.productRepo)),
      kind,
      on,
    );
  } else await chooseOwnMail(db, login, kind, on);

  return null;
}

async function changeRepo(db: Db, login: string, repo: string, on: boolean, entries: RepoEntry[]): Promise<string | null> {
  const entry = entries.find((one) => one.productRepo === repo);
  if (!entry) return 'Ese repositorio no está entre los que ves.';
  const { reposOff } = await choicesOf(db, login);
  if (reposOff.includes(repo) !== on) return null;

  const others = entries.filter((one) => one !== entry && !reposOff.includes(one.productRepo));
  await chooseMailRepo(login, await readMember(login), entry, others, on);
  await chooseRepo(db, login, repo, on);

  return null;
}

// Why it couldn't be, or null. `entries`: the repositories they see.
export async function changeNotices(db: Db, login: string, asked: Change, entries: RepoEntry[]): Promise<string | null> {
  if ('kind' in asked) await chooseKind(db, login, asked.kind, asked.on);
  else if ('detail' in asked) await chooseDetail(db, login, asked.detail);
  else if ('quiet' in asked) await chooseQuiet(db, login, asked.quiet);
  else if ('mail' in asked) return changeMail(db, login, asked.mail, asked.on, entries);
  else return changeRepo(db, login, asked.repo, asked.on, entries);

  return null;
}
