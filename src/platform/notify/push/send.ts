import { createHash } from 'node:crypto';
import * as webpush from 'web-push';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { devicesOf, dropDevice, noteTold, type Device } from './devices.js';
import { pushKeys, type PushKeys } from './keys.js';

// A notice to a person's browsers (#1197), encrypted for each one: whoever
// delivers it (Google, Apple, Mozilla, Microsoft) can't read it.

export interface Notice {
  title: string;
  body?: string;
  // Where it opens: a path of the dashboard.
  path: string;
  // A new one with the same tag takes the place of the last.
  tag: string;
  // Delivered at once, also to a phone saving battery.
  urgent?: boolean;
}

// Who signs it: a page or an address is asked for, and it says nothing of the installation.
const SUBJECT = 'https://github.com/Oskr814/ronin';
const TIMEOUT_MS = 10_000;
// A browser turned off for longer doesn't get it: by then it's old.
const KEEP_S = 4 * 60 * 60;
const GONE = new Set([404, 410]);
// Just turned on, the browser's maker may not know it yet and says it's gone (seen with Google's, for a few seconds).
const NEW_MS = 5 * 60_000;

const clip = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);

// At most 32 characters of a few kinds: a tag says more than that.
const topicOf = (tag: string) => createHash('sha256').update(tag).digest('base64url').slice(0, 32);

export type Sent = 'sent' | 'gone' | 'failed';
export type Deliver = (device: Device, notice: Notice, keys: PushKeys) => Promise<Sent>;

export const deliver: Deliver = async (device, notice, keys) => {
  const payload = JSON.stringify({
    title: clip(notice.title, 120),
    ...(notice.body ? { body: clip(notice.body, 240) } : {}),
    path: notice.path,
    tag: notice.tag,
  });
  try {
    await webpush.sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, payload, {
      vapidDetails: { subject: SUBJECT, ...keys },
      TTL: KEEP_S,
      urgency: notice.urgent ? 'high' : 'normal',
      topic: topicOf(notice.tag),
      timeout: TIMEOUT_MS,
    });

    return 'sent';
  } catch (error) {
    const status = error instanceof webpush.WebPushError ? error.statusCode : null;
    if (status !== null && GONE.has(status)) return 'gone';
    // Without its address: who has it can write to that browser's maker.
    log.error(`avisos: no se pudo entregar en ${new URL(device.endpoint).hostname}: ${status ?? (error as Error).message}`);

    return 'failed';
  }
};

// To all of theirs, or to one. Whether it reached any; a browser that took them off is forgotten.
export async function tellDevices(db: Db, login: string, notice: Notice, { only, send = deliver }: { only?: string; send?: Deliver } = {}): Promise<boolean> {
  const keys = await pushKeys(db);
  if (!keys) return false;
  const devices = (await devicesOf(db, login)).filter((device) => !only || device.id === only);

  const told = await Promise.all(
    devices.map(async (device) => {
      const said = await send(device, notice, keys);
      const sent = said === 'gone' && Date.now() - Date.parse(device.addedAt) < NEW_MS ? 'failed' : said;
      if (sent === 'gone') await dropDevice(db, device.id);
      if (sent === 'sent') await noteTold(db, device.id);

      return sent;
    }),
  );

  return told.includes('sent');
}
