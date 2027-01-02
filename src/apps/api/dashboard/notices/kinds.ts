import { z } from 'zod';

// What the browser's notices tell (#1197), each one turned on and off on its own.
export const OWN_KINDS = ['block', 'review', 'urgent', 'answer', 'preview', 'brief', 'task'] as const;
// What isn't only theirs: off until they want it, and by repository.
export const TEAM_KINDS = ['request', 'meeting', 'others'] as const;
export const NOTICE_KINDS = [...OWN_KINDS, ...TEAM_KINDS] as const;
export type TeamKind = (typeof TEAM_KINDS)[number];
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const isTeamKind = (kind: NoticeKind): kind is TeamKind => (TEAM_KINDS as readonly string[]).includes(kind);

// Those that can go by email too. An answer or a preview is for whoever waits
// for it, and each task says its own.
export const MAIL_KINDS = ['block', 'review', 'brief', ...TEAM_KINDS] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

const WRONG = { error: 'Ese aviso no existe.' };
export const noticeKind = z.enum(NOTICE_KINDS, WRONG);
export const mailKind = z.enum(MAIL_KINDS, WRONG);

// What it says to who doesn't want the detail on a locked screen.
export const BARE: Record<NoticeKind, string> = {
  block: 'Un trabajo necesita tu atención',
  review: 'Un cambio te espera',
  urgent: 'Hay un aviso urgente',
  answer: 'Terminó una respuesta',
  preview: 'Terminó una preview',
  brief: 'El resumen está listo',
  task: 'Terminó una tarea programada',
  request: 'Un pedido espera al equipo',
  meeting: 'Hay propuestas por revisar',
  others: 'Se bloqueó un trabajo del equipo',
};
