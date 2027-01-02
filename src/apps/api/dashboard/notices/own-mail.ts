import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { eventsOf } from '@platform/notify/notifications.js';
import { sendMail, type Mail } from '@platform/notify/notifier.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { readMember } from '@domains/access/team-store.js';
import { mailOf } from '@apps/api/dashboard/brief/mail.js';
import type { Found } from './found.js';
import { noteMailStart, noteTold, type Choices, type OwnMail } from './store.js';
import { untold } from './untold.js';

// What of their own work also goes by email (#1197), to who asked for it: one
// for each, with everything, at any hour.

const FROM_NAME = 'Avisos';
const keyOf = (found: Found) => `mail:${found.key}`;

export function noticeMail({ title, body, path }: Found, to: string, base: string): Mail {
  const links = base ? [`${base}${path}`, `Para dejar de recibirlo: ${base}/ajustes/notificaciones`] : [];

  return { to, subject: title, text: [title, ...(body ? [body] : []), ...links].join('\n\n'), team: true };
}

export type SendMail = (mail: Mail, fromName?: string) => Promise<void>;

export async function mailOwn(
  db: Db,
  login: string,
  found: Found[],
  choices: Choices,
  entries: RepoEntry[],
  now: number,
  send: SendMail = sendMail,
): Promise<number> {
  const theirs = found.filter((one) => one.kind === 'block' || one.kind === 'review');
  // What was there when they asked for it isn't news.
  if (!choices.mailStartedAt) {
    await noteTold(db, login, theirs.map(keyOf), 'skipped');
    await noteMailStart(db, login, new Date(now).toISOString());

    return 0;
  }

  const member = await readMember(login, db);
  // The blocks of that repository already reach them, whoever's they are.
  const twice = (one: Found) =>
    one.blocked !== undefined &&
    eventsOf(
      member ?? {},
      one.blocked,
      entries.find((entry) => entry.productRepo === one.blocked),
    ).includes('bloqueo');
  const fresh = await untold(db, login, theirs, keyOf);
  const wanted = fresh.filter((one) => choices.mail.includes(one.kind as OwnMail) && !twice(one));
  await noteTold(db, login, fresh.filter((one) => !wanted.includes(one)).map(keyOf), 'skipped');
  if (!wanted.length) return 0;
  const to = await mailOf(login);
  if (!to) return 0;

  for (const one of wanted) {
    const sent = await send(noticeMail(one, to, config.dashboard.url), FROM_NAME).then(
      () => true,
      () => false,
    );
    await noteTold(db, login, [keyOf(one)], sent ? 'sent' : 'failed');
  }

  return wanted.length;
}
