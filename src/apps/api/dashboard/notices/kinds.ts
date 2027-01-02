import { z } from 'zod';

// What the browser's notices tell (#1197), each one turned off on its own.
export const NOTICE_KINDS = ['block', 'review', 'urgent', 'answer', 'preview'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const noticeKind = z.enum(NOTICE_KINDS, { error: 'Ese aviso no existe.' });

// What it says to who doesn't want the detail on a locked screen.
export const BARE: Record<NoticeKind, string> = {
  block: 'Un trabajo necesita tu atención',
  review: 'Un cambio te espera',
  urgent: 'Hay un aviso urgente',
  answer: 'Terminó una respuesta',
  preview: 'Terminó una preview',
};
