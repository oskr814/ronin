import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';

// The browsers each person turned the notices on in (#1197).

export interface Device {
  id: string;
  login: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  name: string;
  addedAt: string;
  toldAt: string | null;
}

// The makers of the browsers, which are the ones who deliver a notice. The
// address comes from the page: anything else would make the server ask for
// whatever address someone wrote. Google has two: Chromium's own gets them from the second.
const SERVICES = [/^fcm\.googleapis\.com$/, /^jmt\d+\.google\.com$/, /\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

export function isPushService(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, hostname, port, username } = new URL(endpoint);

  return protocol === 'https:' && !port && !username && SERVICES.some((service) => service.test(hostname));
}

const COLUMNS = ['id', 'login', 'endpoint', 'p256dh', 'auth', 'name', 'created_at', 'told_at'] as const;
const toDevice = ({ created_at, told_at, ...row }: Omit<Device, 'addedAt' | 'toldAt'> & { created_at: Date; told_at: Date | null }): Device => ({
  ...row,
  addedAt: created_at.toISOString(),
  toldAt: told_at?.toISOString() ?? null,
});

export async function devicesOf(db: Db, login: string): Promise<Device[]> {
  const rows = await db.selectFrom('push_devices').select(COLUMNS).where('login', '=', login).orderBy('created_at').execute();

  return rows.map(toDevice);
}

export async function loginsWithDevices(db: Db): Promise<string[]> {
  const rows = await db.selectFrom('push_devices').select('login').distinct().orderBy('login').execute();

  return rows.map((row) => row.login);
}

// A browser is of whoever turned them on in it last.
export async function addDevice(db: Db, login: string, device: Pick<Device, 'endpoint' | 'p256dh' | 'auth' | 'name'>): Promise<string> {
  const row = await db
    .insertInto('push_devices')
    .values({ login, ...device })
    .onConflict((oc) => oc.column('endpoint').doUpdateSet({ login, p256dh: device.p256dh, auth: device.auth, name: device.name }))
    .returning('id')
    .executeTakeFirstOrThrow();

  return row.id;
}

export async function removeDevice(db: Db, login: string, id: string): Promise<void> {
  await db.deleteFrom('push_devices').where('login', '=', login).where('id', '=', id).execute();
}

export async function dropDevice(db: Db, id: string): Promise<void> {
  await db.deleteFrom('push_devices').where('id', '=', id).execute();
}

export async function noteTold(db: Db, id: string): Promise<void> {
  await db
    .updateTable('push_devices')
    .set({ told_at: sql<string>`now()` })
    .where('id', '=', id)
    .execute();
}
