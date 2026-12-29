import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { claimRow, closeLeftLoads, dataOf, loadingIn } from '../preview-data.js';
import { listMessages, openConversation } from '../store.js';
import type { Conversation } from '../types.js';
import { DataLoad } from '@domains/previews/preview/load.js';
import { DataTalk, loadText } from '../preview-talk.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const REPO = 'northwind/shoppingcart';
const ready = { preparado: [], noPreparado: [] };

describe('loadText (#1586)', () => {
  const load = (states: string[], more: object = {}) =>
    ({ rows: states.map((state) => ({ id: state, what: 'a', state })), cut: null, base: [], ...more }) as never;

  it.each([
    ['start', load([]), undefined, 'La preview ya se puede usar, con los datos base.'],
    ['start', load(['loading']), undefined, 'La preview ya se puede usar, con los datos base. Estos llegan mientras tanto:'],
    ['start', load(['done']), ready, 'La preview está lista, con estos datos:'],
    ['start', load([]), ready, 'La preview está lista. Se prueba con los datos base: el pull request no pide otros.'],
    ['start', load([], { cut: 'stop' }), ready, 'La preview está lista, con los datos base.'],
    ['saved', load(['loading']), undefined, 'La preview ya se puede usar. Vuelven los datos que tenía:'],
    ['saved', load(['done']), ready, 'La preview está lista, con los datos que tenía:'],
    ['adjust', load(['loading']), undefined, ''],
    ['adjust', load(['done']), ready, 'Listo:'],
    ['adjust', load(['done'], { cut: 'stop' }), ready, 'Se cargaron estos:'],
    ['adjust', load([], { cut: 'stop' }), ready, 'No se cargó ninguno.'],
    ['adjust', load([], { cut: 'move' }), ready, 'Lo que faltaba pasó al pedido siguiente.'],
  ] as const)('%s, %#', (kind, now, data, said) => {
    expect(loadText(kind, now, data && { data: data as never })).toBe(said);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('a load told in its conversation', () => {
  let db: Db;
  let drop: () => Promise<void> = async () => {};
  let conversation: Conversation;
  let pr = 0;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => drop());
  beforeEach(async () => {
    pr++;
    conversation = await openConversation(db, REPO, { kind: 'change', item: `${REPO}#${pr}`, related: [] });
  });

  const last = async () => (await listMessages(db, conversation.id, 'ana-dev')).messages.at(-1)!;
  const place = () => ({ db, repo: REPO, pr });

  // One that ended with a datum that failed.
  async function failedLoad() {
    const load = new DataLoad();
    const talk = (await DataTalk.open(place(), 'start', load))!;
    const id = load.add({ what: 'Un cupón' });
    load.fail(id, { piece: { what: 'Un cupón', sql: 'MALO;' }, error: 'ERROR:  no existe la columna' });
    await talk.end(ready);

    return id;
  }

  it('is one message, written again as its data goes in', async () => {
    // Arrange
    const load = new DataLoad();
    const talk = (await DataTalk.open(place(), 'start', load))!;

    // Act
    const id = load.add({ what: 'Un pedido vencido' });
    await vi.waitFor(async () => expect(dataOf(await last())!.rows).toHaveLength(1));
    const during = await last();
    await load.run(id, { what: 'Un pedido vencido', sql: 'INSERT 1;' }, async () => ({ ok: true }));
    await talk.end(ready);
    const after = await last();

    // Assert
    expect(during).toMatchObject({ status: 'working', text: expect.stringContaining('Estos llegan mientras tanto') });
    expect(after).toMatchObject({ n: during.n, status: 'done', text: 'La preview está lista, con estos datos:' });
    expect(dataOf(after)!.rows).toMatchObject([{ what: 'Un pedido vencido', state: 'done' }]);
    expect(await loadingIn(db, conversation.id)).toBeNull();
  });

  it('stays as it ended, whatever was still being written', async () => {
    // Arrange
    const said: string[] = [];

    // Act
    for (let i = 0; i < 25; i++) {
      const load = new DataLoad();
      const talk = (await DataTalk.open(place(), 'start', load))!;
      load.tell(['Un pedido vencido', 'Un cupón']);
      await talk.end(ready);
      // Any write left behind is in by now: the same connections serve these.
      await new Promise((resolve) => setTimeout(resolve, 10));
      said.push((await last()).text);
    }

    // Assert
    expect(new Set(said)).toEqual(new Set(['La preview está lista, con estos datos:']));
  });

  it('says nothing where nobody has written', async () => {
    expect(await DataTalk.open({ db, repo: REPO, pr: 9999 }, 'start', new DataLoad())).toBeNull();
  });

  it('gives a datum that failed to whoever tries it first', async () => {
    // Arrange
    const id = await failedLoad();

    // Act
    const [one, other] = await Promise.all([claimRow(db, conversation, id), claimRow(db, conversation, id)]);
    const found = await DataTalk.reopen({ ...place(), conversation: conversation.id }, id);

    // Assert
    expect([one, other].filter(Boolean)).toHaveLength(1);
    expect(await last()).toMatchObject({ status: 'working', event: { data: { rows: [{ id, state: 'loading' }] } } });
    expect(found!.row).toMatchObject({ id, piece: { sql: 'MALO;' } });
  });

  it('closes one whose worker went, with what it left', async () => {
    // Arrange
    const load = new DataLoad();
    await DataTalk.open(place(), 'start', load);
    const id = load.add({ what: 'Un pedido vencido' });
    await load.run(id, { what: 'Un pedido vencido', sql: 'INSERT 1;' }, async () => ({ ok: true }));
    load.add({ what: 'Un cupón' });
    await vi.waitFor(async () => expect(dataOf(await last())!.rows).toHaveLength(2));
    load.onChange(null);

    // Act
    await closeLeftLoads(db, REPO, { busy: async () => true, quietMs: 0 });
    const busy = await last();
    await closeLeftLoads(db, REPO, { busy: async () => false, quietMs: 0 });

    // Assert
    expect(busy.status).toBe('working');
    expect(await last()).toMatchObject({ status: 'done', text: 'La carga de los datos se cortó. Quedaron estos:' });
    expect(dataOf(await last())!.rows.map((r) => r.what)).toEqual(['Un pedido vencido']);
  });
});
