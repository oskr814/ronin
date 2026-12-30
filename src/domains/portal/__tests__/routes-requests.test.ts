import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rm } from 'node:fs/promises';
import { Hono } from 'hono';
import { config } from '@platform/config/config.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { onError } from '@platform/http/middleware.js';
import { createUser, getUser, updateUser } from '@domains/access/accounts.js';
import type { PortalUser } from '@domains/access/types.js';
import { personOverview } from '../person-overview.js';
import { getRequest, listWithTalks as listAll, updateRequest } from '../requests.js';
import { requestRoutes } from '../routes-requests.js';
import type { PersonEnv } from '../types.js';

// The portal, the meetings, the deploys and the sessions are in the database (#831).
useTestDb([
  'portal_requests',
  'portal_users',
  'meetings',
  'deploys',
  'portal_updates',
  'dashboard_sessions',
  'quotas',
  'repo_state',
  'locks',
  'lock_waits',
  'runs',
  'settings_log',
]);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sendMail = vi.fn(async () => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...(args as [])) }));

const LIMITS = { dailyLimit: 2, priorityDailyLimit: 1, atOnceLimit: 3 };
const entries = [
  {
    productRepo: 'northwind/shoppingcart',
    productRepoPath: '/x',
    portal: { name: 'Northwind', apps: { backoffice: { name: 'Backoffice' }, tienda: { name: 'Tienda' } } },
  },
];
const launch = vi.fn(async () => {});
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const png = `data:image/png;base64,${PNG.toString('base64')}`;

const deps = { entries: async () => entries, launch };
const app = new Hono<PersonEnv>()
  .onError(onError)
  .get('/api/portal/me', async (c) => c.json(await personOverview(c.env.person, LIMITS, deps)))
  .route('/api/portal/requests', requestRoutes(LIMITS, deps));

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  launch.mockClear();
});

const person = (email: string, grants = [{ repo: 'northwind/shoppingcart', app: 'backoffice' }]) =>
  createUser({ email, name: 'María Fernández', grants, createdBy: 'oskr814' });

// As the listener calls it: with the account of the session, as it is now.
const call = async (user: PortalUser, path: string, init: RequestInit = {}) =>
  app.fetch(new Request(`http://localhost${path}`, init), { person: (await getUser(user.id))! } as PersonEnv['Bindings']);
const get = (user: PortalUser, path: string) => call(user, path);
const post = (user: PortalUser, path: string, body: unknown) =>
  call(user, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// ronin read them, and they're requests: until then they don't count (#1467).
const readAll = async () => {
  for (const r of await listAll()) await updateRequest(r.number, (x) => void delete x.talk);
};

describe('the requests of a person', () => {
  it('opens a request in an app the person has, with images, and starts ronin reading it', async () => {
    const user = await person('mf@x.com');
    const res = await post(user, '/api/portal/requests', {
      repo: 'northwind/shoppingcart',
      app: 'backoffice',
      text: 'Que el nombre del cliente sea un enlace',
      images: [png],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      number: 1,
      title: 'Que el nombre del cliente sea un enlace',
      appName: 'Northwind · Backoffice',
      status: 'thinking',
      messages: [{ from: 'person', images: ['/api/portal/requests/1/images/1-1.png'] }],
    });
    expect(body).not.toHaveProperty('userId');
    expect(launch).toHaveBeenCalledWith(1);

    const img = await get(user, '/api/portal/requests/1/images/1-1.png');
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await img.arrayBuffer())).toEqual(PNG);
    expect((await (await get(user, '/api/portal/requests')).json()).map((r: { number: number; messages: number }) => [r.number, r.messages])).toEqual([[1, 1]]);
  });

  it('refuses an app the person does not have, and an empty message', async () => {
    const user = await person('mf@x.com');
    expect((await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'tienda', text: 'x' })).status).toBe(400);
    expect((await (await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: '  ' })).json()).error).toMatch(
      /Escribe qué necesitas/,
    );
    expect(launch).not.toHaveBeenCalled();
  });

  it('refuses a body larger than its images allow, with what the page shows', async () => {
    const user = await person('mfernandez@example.com');
    const res = await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: 'x'.repeat(30 * 1024 * 1024) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/no llegó bien/);
  });

  it('stops at the daily limit, the account’s own when it has one', async () => {
    const user = await person('mf@x.com');
    const open = () => post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: 'otro' });
    expect((await open()).status).toBe(200);
    expect((await open()).status).toBe(200);
    await readAll();
    const third = await open();
    expect(third.status).toBe(429);
    expect((await third.json()).error).toMatch(/tope de 2 pedidos/);
    await updateUser(user.id, { dailyLimit: 3 });
    expect((await open()).status).toBe(200);
    await readAll();
    expect((await (await get(user, '/api/portal/me')).json()).today).toEqual({ used: 3, limit: 3, priorityUsed: 0, priorityLimit: 1 });
  });

  it('takes an answer and starts reading again', async () => {
    const user = await person('mf@x.com');
    await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Hola' });
    launch.mockClear();
    await updateRequest(1, (r) => {
      r.status = 'asking';
    });
    const res = await post(user, '/api/portal/requests/1/messages', { text: 'En las tres pantallas' });
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('thinking');
    expect(launch).toHaveBeenCalledWith(1);
    expect((await getRequest(1))?.messages.map((m) => m.text)).toEqual(['Hola', 'En las tres pantallas']);
  });

  it('never shows someone else’s request, nor the team’s summary', async () => {
    const a = await person('mf@x.com');
    await post(a, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Hola', images: [png] });
    await updateRequest(1, (r) => {
      r.status = 'minor';
      r.verdict = { kind: 'minor', summary: 'ClientInfoPanel.tsx', instruction: 'secreto', at: '' };
    });
    expect(JSON.stringify(await (await get(a, '/api/portal/requests/1')).json())).not.toMatch(/ClientInfoPanel|secreto/);
    const b = await person('otro@x.com');
    for (const path of ['/api/portal/requests/1', '/api/portal/requests/1/images/1-1.png']) expect((await get(b, path)).status, path).toBe(404);
    expect((await post(b, '/api/portal/requests/1/messages', { text: 'x' })).status).toBe(404);
    expect(await (await get(b, '/api/portal/requests')).json()).toEqual([]);
  });

  it('shows the prototype with its captions and the adjustments left, and takes the decision on it', async () => {
    const user = await person('mf@x.com');
    await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Hola' });
    expect((await post(user, '/api/portal/requests/1/decision', { decision: 'aprobar' })).status).toBe(400);
    await updateRequest(1, (r) => {
      r.status = 'proposed';
      r.verdict = { kind: 'minor', proposal: 'p', instruction: 'secreto', summary: 'ClientInfoPanel.tsx', at: '' };
      r.messages.push({ id: 2, from: 'ronin', text: 'Así quedaría', images: ['p1-antes-1.png'], captions: ['Antes: hoy'], at: '' });
      r.prototypes = [{ round: 1, summary: 'Link en ClientInfoPanel', patch: '1.diff', messageId: 2, at: '' }];
    });
    const view = await (await get(user, '/api/portal/requests/1')).json();
    expect(view).toMatchObject({
      status: 'proposed',
      adjustmentsLeft: 2,
      messages: [{}, { images: ['/api/portal/requests/1/images/p1-antes-1.png'], captions: ['Antes: hoy'] }],
    });
    expect(JSON.stringify(view)).not.toMatch(/ClientInfoPanel|secreto|1\.diff/);
    expect((await post(user, '/api/portal/requests/1/decision', { decision: 'quizás' })).status).toBe(400);
    const res = await post(user, '/api/portal/requests/1/decision', { decision: 'rechazar', text: 'No era eso' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'big', messages: [{}, {}, { from: 'person', text: 'No era eso' }, { from: 'ronin' }] });
    // Once to read it, once to open the team's issue.
    expect(launch).toHaveBeenCalledTimes(2);
    const other = await person('otro@x.com');
    expect((await post(other, '/api/portal/requests/1/decision', { decision: 'aprobar' })).status).toBe(404);
  });

  it('approves as prioritario with why, up to the day’s limit, and lists it first while open (#430)', async () => {
    const user = await person('mf@x.com');
    for (const text of ['Uno', 'Dos']) await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text });
    await readAll();
    for (const n of [1, 2]) {
      await updateRequest(n, (r) => {
        r.status = 'proposed';
        r.verdict = { kind: 'minor', proposal: 'p', instruction: 'i', summary: 's', at: '' };
      });
    }
    sendMail.mockClear();
    const decide = (n: number, priority: unknown) => post(user, `/api/portal/requests/${n}/decision`, { decision: 'aprobar', priority });
    expect((await (await decide(1, { impact: 'urgente', reason: 'x' })).json()).error).toMatch(/por qué no puede esperar/);
    expect((await (await decide(1, { impact: 'blocks', reason: ' ' })).json()).error).toMatch(/qué pasa si no está a tiempo/);
    expect((await (await decide(1, { impact: 'deadline', reason: 'Cierre' })).json()).error).toMatch(/fecha límite/);
    expect((await (await decide(1, { impact: 'deadline', reason: 'Cierre', deadline: '2000-01-01' })).json()).error).toMatch(/ya pasó/);

    const res = await decide(1, { impact: 'deadline', reason: 'Cierre de mes', deadline: '2999-10-31' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'awaiting-dev',
      prioritized: true,
      priority: { impact: 'deadline', deadline: '2999-10-31', reason: 'Cierre de mes', removed: false },
    });
    expect((await getRequest(1))!.events!.map((e) => e.kind)).toContain('priority');
    // The team's email says it.
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringMatching(/^\[ronin\] Prioritario · Pedido P-1/), text: expect.stringContaining('Cierre de mes') }),
      expect.anything(),
    );
    expect((await (await get(user, '/api/portal/me')).json()).today).toMatchObject({ priorityUsed: 1, priorityLimit: 1 });

    // One a day: the second waits for tomorrow; approving it without, it goes.
    const second = await decide(2, { impact: 'blocks', reason: 'Lo necesito' });
    expect(second.status).toBe(429);
    expect((await second.json()).error).toMatch(/Mañana puedes marcar más/);
    expect((await post(user, '/api/portal/requests/2/decision', { decision: 'aprobar' })).status).toBe(200);

    // Newest first, but the prioritario above.
    expect((await (await get(user, '/api/portal/requests')).json()).map((r: { number: number; prioritized: boolean }) => [r.number, r.prioritized])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it('shows the interview’s questions, takes the answers, the summary’s confirmation or correction, and skipping it (#225)', async () => {
    const user = await person('mf@x.com');
    await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Precios para mayoristas' });
    expect((await post(user, '/api/portal/requests/1/interview', { answers: [] })).status).toBe(400);
    const questions = [{ id: 'quien', kind: 'one', text: '¿Quién decide?', options: ['Ventas', 'Administración'] }];
    await updateRequest(1, (r) => {
      r.status = 'interviewing';
      r.interview = { rounds: 1, corrections: 0 };
      r.verdict = { kind: 'big', reason: 'Regla nueva', summary: 'PriceListService.cs', at: '' };
      r.messages.push({ id: 2, from: 'ronin', text: 'Respóndeme esto', images: [], questions: questions as never, at: '' });
    });
    const view = await (await get(user, '/api/portal/requests/1')).json();
    expect(view).toMatchObject({ status: 'interviewing', interview: { round: 1, rounds: 2, correctionsLeft: 2 }, messages: [{}, { questions }] });
    expect(JSON.stringify(view)).not.toMatch(/PriceListService/);
    const other = await person('otro@x.com');
    expect((await post(other, '/api/portal/requests/1/interview', { answers: [{ id: 'quien', choices: [0] }] })).status).toBe(404);
    expect((await post(user, '/api/portal/requests/1/interview', { answers: [{ id: 'quien', choices: [7] }] })).status).toBe(400);
    const answered = await post(user, '/api/portal/requests/1/interview', { answers: [{ id: 'quien', choices: [1] }], note: 'Nada más' });
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({
      status: 'thinking',
      messages: [{}, {}, { from: 'person', text: 'Nada más', answers: [{ id: 'quien', question: '¿Quién decide?', answer: 'Administración' }] }],
    });
    expect(launch).toHaveBeenCalledTimes(2);

    await updateRequest(1, (r) => {
      r.status = 'confirming';
      r.messages.push({
        id: 4,
        from: 'ronin',
        text: 'Así lo entendí',
        images: [],
        understood: { decisions: [{ topic: 'Quién decide', decision: 'Administración' }], out: [], team: [] },
        at: '',
      });
    });
    expect((await post(user, '/api/portal/requests/1/understood', { text: 'x' })).status).toBe(400);
    const corrected = await post(user, '/api/portal/requests/1/understood', { ok: false, text: 'También ventas' });
    expect(await corrected.json()).toMatchObject({ status: 'thinking', interview: { correctionsLeft: 1 } });
    await updateRequest(1, (r) => {
      r.status = 'confirming';
    });
    const confirmed = await post(user, '/api/portal/requests/1/understood', { ok: true });
    expect(await confirmed.json()).toMatchObject({
      status: 'big',
      messages: [{}, {}, {}, { understood: { decisions: [{ topic: 'Quién decide' }] } }, {}, { confirmed: true }, { from: 'ronin' }],
    });
    expect((await post(user, '/api/portal/requests/1/skip', {})).status).toBe(400);

    await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Otro' });
    await updateRequest(2, (r) => {
      r.status = 'interviewing';
      r.messages.push({ id: 2, from: 'ronin', text: 'Respóndeme esto', images: [], questions: questions as never, at: '' });
    });
    expect(await (await post(user, '/api/portal/requests/2/skip', {})).json()).toMatchObject({
      status: 'big',
      messages: [{}, {}, { skipped: true }, { from: 'ronin' }],
    });
    // The mail goes out after the answer (#411): noted before the next test
    // empties the data.
    await vi.waitFor(async () => expect((await getRequest(2))?.events?.some((e) => e.kind === 'mail')).toBe(true));
  });

  it('cancels a request while nobody took it, only its owner', async () => {
    const user = await person('mf@x.com');
    await post(user, '/api/portal/requests', { repo: 'northwind/shoppingcart', app: 'backoffice', text: 'Hola' });
    expect(await (await get(user, '/api/portal/requests/1')).json()).toMatchObject({ cancellable: true });
    const other = await person('otro@x.com');
    expect((await post(other, '/api/portal/requests/1/cancel', {})).status).toBe(404);
    const res = await post(user, '/api/portal/requests/1/cancel', {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'cancelled', cancellable: false });
    expect((await post(user, '/api/portal/requests/1/cancel', {})).status).toBe(400);
    await updateRequest(1, (r) => {
      r.status = 'approved';
    });
    expect(await (await get(user, '/api/portal/requests/1')).json()).toMatchObject({ cancellable: false });
  });
});
