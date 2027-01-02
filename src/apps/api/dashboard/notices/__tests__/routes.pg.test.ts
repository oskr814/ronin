import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { forgetPushKeys, pushKeys } from '@platform/notify/push/keys.js';
import { noticesRoutes, type NoticesView } from '../routes.js';

// Turning the browser's notices on and choosing them (#1197): each person, only their own.

let db: Db;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
const ENTRIES = ['northwind/shoppingcart', 'northwind/backoffice'].map((productRepo) => ({ productRepo }));
vi.mock('@domains/access/visible.js', () => ({ visibleRepos: async () => ENTRIES }));
vi.mock('@platform/notify/notifier.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/notify/notifier.js')>()),
  mailEnabled: () => true,
}));
vi.mock('@platform/config/reach.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/reach.js')>()),
  install: () => ({ people: 'many' }),
}));
vi.mock('@platform/logger.js', () => ({ log: { error: console.error, info: vi.fn() } }));
const key = vi.hoisted(() => ({ value: '' }));
vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();

  return {
    ...real,
    config: {
      ...real.config,
      get connectionsKey() {
        return key.value;
      },
    },
  };
});

const DEVICE = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'BPk_x', auth: 'au-th' }, name: 'Chrome en Linux' };

describe.skipIf(!TEST_DATABASE_URL)('/api/notices', () => {
  let drop: () => Promise<void>;
  const app = new Hono().route('/api/notices', noticesRoutes() as unknown as Hono);
  const ask = async (login: string, method: string, path = '', body?: unknown) => {
    const answer = await app.request(
      `/api/notices${path}`,
      { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) },
      { session: { login }, access: { admin: false, repos: [] } },
    );

    return { status: answer.status, body: (await answer.json()) as { id: string; error?: string; notices: NoticesView } & NoticesView };
  };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => drop());
  beforeEach(async () => {
    forgetPushKeys();
    key.value = 'k'.repeat(40);
    for (const table of ['push_keys', 'push_devices', 'notice_people', 'team_members', 'users'] as const) await db.deleteFrom(table).execute();
  });

  it('gives the public key, and everything on until they choose', async () => {
    const { body } = await ask('ana', 'GET');
    const again = await ask('luis', 'GET');

    expect(body).toMatchObject({ detail: true, devices: [], kinds: { block: true, review: true, urgent: true, answer: true, preview: true } });
    expect(body.key).toMatch(/^[\w-]{80,}$/);
    expect(again.body.key).toBe(body.key);
    expect(JSON.stringify(body)).not.toContain((await pushKeys(db))!.privateKey);
  });

  it("registers a device and removes it, and nobody else's", async () => {
    const added = await ask('ana', 'POST', '/devices', DEVICE);
    const { id } = added.body;
    await ask('luis', 'DELETE', `/devices/${id}`);
    const kept = await ask('ana', 'GET');
    const removed = await ask('ana', 'DELETE', `/devices/${id}`);

    expect(added.status).toBe(200);
    expect(kept.body.devices).toEqual([{ id, name: 'Chrome en Linux', toldAt: null }]);
    expect(JSON.stringify(kept.body)).not.toContain(DEVICE.endpoint);
    expect(removed.body.devices).toEqual([]);
  });

  it('a browser is of whoever turned them on in it last', async () => {
    await ask('ana', 'POST', '/devices', DEVICE);
    await ask('luis', 'POST', '/devices', DEVICE);

    expect((await ask('ana', 'GET')).body.devices).toEqual([]);
    expect((await ask('luis', 'GET')).body.devices).toHaveLength(1);
  });

  it.each([
    'http://fcm.googleapis.com/x',
    'https://127.0.0.1/x',
    'https://fcm.googleapis.com.example.com/x',
    'https://fcm.googleapis.com:8080/x',
    'https://push.apple.com@example.com/x',
    'https://jmt17.google.com.example.com/x',
    'no es una dirección',
  ])("doesn't take an address that isn't a browser's: %s", async (endpoint) => {
    const { status } = await ask('ana', 'POST', '/devices', { ...DEVICE, endpoint });

    expect(status).toBe(400);
    expect(await db.selectFrom('push_devices').selectAll().execute()).toEqual([]);
  });

  it.each([
    'https://jmt17.google.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://db5p.notify.windows.com/w/?token=abc',
  ])("takes the one of each browser's maker: %s", async (endpoint) => {
    expect((await ask('ana', 'POST', '/devices', { ...DEVICE, endpoint })).status).toBe(200);
  });

  it('keeps what each one chose', async () => {
    await ask('ana', 'PATCH', '', { kind: 'preview', on: false });
    await ask('ana', 'PATCH', '', { detail: false });

    expect((await ask('ana', 'GET')).body).toMatchObject({ detail: false, kinds: { preview: false, block: true } });
    expect((await ask('luis', 'GET')).body).toMatchObject({ detail: true, kinds: { preview: true } });
    expect((await ask('ana', 'PATCH', '', { kind: 'otro', on: false })).status).toBe(400);
  });

  describe('by email', () => {
    const CHOSEN = { 'northwind/shoppingcart': ['pedido-revisar', 'bloqueo'], 'northwind/backoffice': ['bloqueo'] };
    const join = async (email: string | null = 'persona@gmail.com') => {
      const { id } = await db.insertInto('users').values({ name: 'Ana', login: 'ana', email }).returning('id').executeTakeFirstOrThrow();
      await db
        .insertInto('team_members')
        .values({ user_id: id, login: 'ana', notify: JSON.stringify(CHOSEN) } as never)
        .execute();
    };
    const notify = async () => (await db.selectFrom('team_members').select('notify').where('login', '=', 'ana').executeTakeFirstOrThrow()).notify;

    it('shows what was chosen by repository, and leaves it as it was until it changes', async () => {
      await join();

      const { body } = await ask('ana', 'GET');

      expect(body.mail).toEqual({
        to: 'persona@gmail.com',
        kinds: { block: 'off', review: 'off', brief: null, request: 'some', meeting: 'off', others: 'on' },
      });
      expect(await notify()).toEqual(CHOSEN);
    });

    it('turns a kind on in every repository but the ones left out', async () => {
      await join();

      await ask('ana', 'PATCH', '', { repo: 'northwind/backoffice', on: false });
      const { body } = await ask('ana', 'PATCH', '', { mail: 'meeting', on: true });

      expect(body.mail!.kinds.meeting).toBe('on');
      expect(body.repos).toEqual([
        { repo: 'northwind/shoppingcart', on: true },
        { repo: 'northwind/backoffice', on: false },
      ]);
      expect(await notify()).toEqual({ 'northwind/shoppingcart': ['pedido-revisar', 'reunion', 'bloqueo'], 'northwind/backoffice': [] });
    });

    it("asks for an address first, and doesn't take a repository they don't see", async () => {
      await join(null);

      const mail = await ask('ana', 'PATCH', '', { mail: 'block', on: true });
      const repo = await ask('ana', 'PATCH', '', { repo: 'contoso/contoso', on: false });

      expect(mail.status).toBe(409);
      expect(repo.body.error).toMatch(/no está entre los que ves/);
    });
  });

  it('keeps the quiet hours, each part on its own', async () => {
    await ask('ana', 'PATCH', '', { quiet: { from: '19:30' } });
    const { body } = await ask('ana', 'PATCH', '', { quiet: { weekend: false } });

    expect(body.quiet).toMatchObject({ on: true, from: '19:30', to: '08:00', weekend: false });
    expect((await ask('ana', 'PATCH', '', { quiet: { from: '25:00' } })).status).toBe(400);
  });

  it('with another secret, makes another key and the devices turn them on again', async () => {
    const before = (await ask('ana', 'POST', '/devices', DEVICE)).body.notices.key;
    forgetPushKeys();
    key.value = 'z'.repeat(40);

    const after = (await ask('ana', 'GET')).body;
    const view = (await ask('ana', 'GET')).body;

    expect(after.key).not.toBe(before);
    expect(view.devices).toEqual([]);
  });
});
