import { setTimeout } from 'node:timers/promises';
import { Hono } from 'hono';
import { z } from 'zod';
import { getDb, type Db } from '@platform/db/db.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { addDevice, devicesOf, isPushService, removeDevice } from '@platform/notify/push/devices.js';
import { pushKeys } from '@platform/notify/push/keys.js';
import { tellDevices } from '@platform/notify/push/send.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { NOTICE_KINDS, noticeKind, type NoticeKind } from './kinds.js';
import { chooseDetail, chooseKind, choicesOf, noteStart } from './store.js';

// The browser's notices (#1197), under /api/notices, each person only their own:
//   GET    /api/notices               what they chose, where they turned them on, and the key to turn them on with
//   PATCH  /api/notices               { kind, on } or { detail }
//   POST   /api/notices/devices       { endpoint, keys, name } this browser
//   DELETE /api/notices/devices/:id   one of theirs
//   POST   /api/notices/devices/:id/test   a notice to see that it arrives

export interface NoticesView {
  // Null when the installation can't sign them.
  key: string | null;
  kinds: Record<NoticeKind, boolean>;
  detail: boolean;
  devices: Array<{ id: string; name: string; toldAt: string | null }>;
}

const MAX_BODY = 4 * 1024;
const MOST_DEVICES = 20;
const TEST_TRIES = 5;
const AGAIN_MS = 3_000;
const code = (most: number) =>
  z
    .string()
    .regex(/^[\w-]+=*$/)
    .max(most);
const device = z
  .object({
    endpoint: z.string().max(1_000).refine(isPushService, 'Este navegador recibe los avisos por un servicio que no se reconoce.'),
    keys: z.object({ p256dh: code(120), auth: code(60) }),
    name: z.string().trim().min(1).max(80),
  })
  .strict();
const change = z.union([z.object({ kind: noticeKind, on: z.boolean() }).strict(), z.object({ detail: z.boolean() }).strict()]);
const isId = (id: string) => z.uuid().safeParse(id).success;

async function viewOf(db: Db, login: string): Promise<NoticesView> {
  const [keys, choices, devices] = await Promise.all([pushKeys(db), choicesOf(db, login), devicesOf(db, login)]);

  return {
    key: keys?.publicKey ?? null,
    kinds: Object.fromEntries(NOTICE_KINDS.map((kind) => [kind, !choices.off.includes(kind)])) as Record<NoticeKind, boolean>,
    detail: choices.detail,
    devices: devices.map(({ id, name, toldAt }) => ({ id, name, toldAt })),
  };
}

export function noticesRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', async (c) => c.json(await viewOf(getDb(), c.env.session.login), 200))
    .patch('/', onlyJson, jsonBody(MAX_BODY, 'Falta qué cambiar.'), body(change), async (c) => {
      const db = getDb();
      const { login } = c.env.session;
      const asked = c.req.valid('json');
      if ('detail' in asked) await chooseDetail(db, login, asked.detail);
      else await chooseKind(db, login, asked.kind, asked.on);

      return c.json(await viewOf(db, login), 200);
    })
    .post('/devices', onlyJson, jsonBody(MAX_BODY, 'Falta el dispositivo.'), body(device), async (c) => {
      const db = getDb();
      const { login } = c.env.session;
      const { endpoint, keys, name } = c.req.valid('json');
      const before = await devicesOf(db, login);
      if (before.length >= MOST_DEVICES && !before.some((one) => one.endpoint === endpoint))
        return c.json({ error: 'Hay demasiados dispositivos. Quita alguno que ya no uses.' }, 409);
      // The first one starts from now: not with what was already there.
      if (!before.length) await noteStart(db, login, null);
      const id = await addDevice(db, login, { endpoint, ...keys, name });

      return c.json({ id, notices: await viewOf(db, login) }, 200);
    })
    .delete('/devices/:id', async (c) => {
      const db = getDb();
      const { login } = c.env.session;
      const id = c.req.param('id');
      if (isId(id)) await removeDevice(db, login, id);

      return c.json(await viewOf(db, login), 200);
    })
    .post('/devices/:id/test', onlyJson, async (c) => {
      const id = c.req.param('id');
      const notice = { title: 'Así se ve un aviso', body: 'Este dispositivo ya los recibe.', path: '/ajustes/notificaciones', tag: 'test', urgent: true };
      // Tried right after turning them on, it may take some seconds to be known.
      let sent = false;
      for (let tries = 0; isId(id) && !sent && tries < TEST_TRIES; tries++) {
        if (tries) await setTimeout(AGAIN_MS);
        sent = await tellDevices(getDb(), c.env.session.login, notice, { only: id });
      }
      if (!sent) return c.json({ error: 'No se pudo entregar. Quita este dispositivo y vuelve a activarlo.' }, 502);

      return c.json({ ok: true as const }, 200);
    });
}
