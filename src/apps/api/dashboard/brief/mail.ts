import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { mailEnabled, sendMail, type Mail } from '@platform/notify/notifier.js';
import { readMember } from '@domains/access/team-store.js';
import { takeMails, type BriefMail } from '@domains/chat/brief/mails.js';
import { enabledBriefs } from '@domains/chat/brief/store.js';

// The brief, and what was urgent, also by email (#961), to who asked for it:
// what the chat says, once it's written. A day without news sends nothing.

export const FROM_NAME = 'Resumen';

// Nothing to tell: as the prompt has them written (domains/chat/brief/prompt.ts).
const QUIET = /^\W*(nada nuevo desde|no es urgente)/i;
export const nothingNew = (text: string) => QUIET.test(text);

// Its Markdown as plain text, with each link's address whole.
export const plain = (markdown: string, base: string) =>
  markdown
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => {
      const whole = url.startsWith('/') ? `${base}${url}` : url;

      return label === whole ? whole : `${label} (${whole})`;
    })
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1');

export function briefMail({ urgent, text }: BriefMail, to: string, base: string): Mail | null {
  if (nothingNew(text)) return null;
  const said = plain(text, base).trim();
  const first = (said.split('\n')[0] ?? '').replace(/[.:]$/, '').slice(0, 120);

  return {
    to,
    subject: `${urgent ? 'Urgente' : 'Resumen'}: ${first}`,
    text: [said, ...(base ? [`Para responder o decidir: ${base}/`, `Para dejar de recibirlo por correo: ${base}/seguimiento`] : [])].join('\n\n'),
    team: true,
  };
}

export const NO_MAIL = 'No hay un correo adonde mandarlo.';

// Where they'd get it, or null without an address or a way to send.
export async function mailOf(login: string): Promise<string | null> {
  return mailEnabled() ? ((await readMember(login))?.email ?? null) : null;
}

export async function mailBriefs(db: Db): Promise<void> {
  for (const brief of await enabledBriefs(db)) {
    if (!brief.mail) continue;
    try {
      const to = await mailOf(brief.login);
      if (!to) continue;
      for (const said of await takeMails(db, brief)) {
        const mail = briefMail(said, to, config.dashboard.url);
        if (mail) await sendMail(mail, FROM_NAME);
      }
    } catch (error) {
      log.error(`planificador: no se pudo enviar por correo el resumen de ${brief.login}`, error);
    }
  }
}
