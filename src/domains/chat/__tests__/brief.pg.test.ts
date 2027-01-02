import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { startChatActions, type ChatActions } from '../actions/session.js';
import { addProposal, claimProposal, discardProposal, listProposals, rewriteProposal, settleProposal } from '../brief/proposals.js';
import { BRIEF_EVENT, briefDue, getBrief, nextBrief, saveBrief, takeDay } from '../brief/store.js';
import { addMessage, listMessages } from '../store.js';
import { answered, newConversation, REPO, serving } from './helpers.js';

// The morning's brief (#961): when it's due, a turn of its own that only
// reads and proposes, and issues decided once for the whole workspace.

const ANA = 'ana-dev';
const ZONE = 'America/Tegucigalpa';
// Wednesday, 07:59 and 08:00 there.
const BEFORE = new Date('2026-12-16T13:59:00Z');
const AT = new Date('2026-12-16T14:00:00Z');
const SATURDAY = new Date('2026-12-19T18:00:00Z');

describe('when a brief is due', () => {
  it('is due from its hour, in the team’s time zone, once a day and never on a weekend', () => {
    // Arrange
    const brief = { at: '08:00', lastDay: '2026-12-15' };

    // Act
    const due = [BEFORE, AT, SATURDAY].map((now) => briefDue(brief, now, ZONE));
    const again = briefDue({ ...brief, lastDay: '2026-12-16' }, AT, ZONE);

    // Assert
    expect(due).toEqual([null, '2026-12-16', null]);
    expect(again).toBeNull();
  });

  it('comes next on the following working day', () => {
    // Act
    const next = [
      nextBrief({ at: '08:00', lastDay: '2026-12-18' }, new Date('2026-12-18T20:00:00Z'), ZONE),
      nextBrief({ at: '08:00', lastDay: null }, BEFORE, ZONE),
    ];

    // Assert
    expect(next).toEqual(['2026-12-21', '2026-12-16']);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('the brief, kept and answered', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let workspace = '';
  let acting: ChatActions | null = null;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    workspace = String(
      (await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id,
    );
  });

  afterEach(async () => {
    await acting?.server.close();
    acting = null;
  });

  afterAll(async () => {
    await drop();
  });

  const propose = (title: string) =>
    addProposal(db, { workspaceId: workspace, repo: REPO, title, body: 'Qué pasa', reason: '212 veces', type: null, proposedBy: ANA });

  it('waits for the next day when it is turned on, or moved, past its hour', async () => {
    // Act
    const late = await saveBrief(db, workspace, ANA, { enabled: true }, AT, ZONE);
    const early = await saveBrief(db, workspace, 'luis-dev', { enabled: true }, BEFORE, ZONE);
    const taken = [await takeDay(db, early, '2026-12-16', true), await takeDay(db, early, '2026-12-16', true)];

    // Assert
    expect([late.lastDay, early.lastDay]).toEqual(['2026-12-16', null]);
    expect(taken).toEqual([true, false]);
    expect((await getBrief(db, workspace, 'luis-dev'))?.lastAt).not.toBeNull();
  });

  it('is decided by whoever gets there first, and comes back when it could not be created', async () => {
    // Arrange
    const proposal = await propose('El pago falla');

    // Act
    const claims = await Promise.all([claimProposal(db, proposal.id, ANA), claimProposal(db, proposal.id, 'luis-dev')]);
    const discarded = await discardProposal(db, proposal.id, 'luis-dev');
    await settleProposal(db, proposal.id, null);
    const back = await claimProposal(db, proposal.id, 'luis-dev');
    await settleProposal(db, proposal.id, { id: `${REPO}#9`, ref: '#9', url: 'https://github.com/x' });
    const after = (await listProposals(db, workspace, [REPO], { decided: true })).find((p) => p.id === proposal.id);

    // Assert
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(discarded).toBe(false);
    expect(back?.decidedBy).toBe('luis-dev');
    expect(after).toMatchObject({ status: 'created', decidedBy: 'luis-dev', issue: { ref: '#9' } });
  });

  it('opens a discarded one again when it is proposed because it got worse', async () => {
    // Arrange
    const proposal = await propose('El reporte se corta');
    await discardProposal(db, proposal.id, ANA);

    // Act
    const text = { title: 'El reporte se corta', body: 'Peor', reason: 'El triple que ayer', type: null };
    const asOpen = await rewriteProposal(db, proposal.id, 'open', text);
    const worse = await rewriteProposal(db, proposal.id, 'discarded', text);

    // Assert
    expect(asOpen).toBeNull();
    expect(worse).toMatchObject({ status: 'open', decidedBy: null, reason: 'El triple que ayer' });
  });

  it('only reads and proposes in its turn, and what the person writes meanwhile waits for one of its own', async () => {
    // Arrange
    const conversation = await newConversation(db);
    acting = await startChatActions({ conversation: conversation.id, repo: REPO, label: 'chat', db, fromRun: () => true, wait: { takeMs: 50, pollMs: 10 } });
    acting.server.bind(process.pid);
    const act = async (name: string, input: object) =>
      (await (
        await fetch(`${acting!.server.url}/actions/${name}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${acting!.server.token}`, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
      ).json()) as { ok: boolean; error?: string };
    const offered = ['ronin', 'read.item', 'propose-issues'].map((action) => ({ action, item: `workspace:${workspace}` }));
    await addMessage(db, conversation, {
      kind: 'person',
      author: ANA,
      text: 'Haz el resumen',
      status: 'queued',
      event: { code: BRIEF_EVENT, data: { day: '2026-12-16' } },
      offered,
    });
    await addMessage(db, conversation, { kind: 'person', author: ANA, text: 'Ya lo vi', status: 'queued', offered });
    const tried: Array<{ ok: boolean; error?: string }> = [];
    const { chat, agents } = await serving(
      db,
      conversation,
      ANA,
      [
        async () => {
          await addMessage(db, conversation, { kind: 'person', author: ANA, text: 'Otra cosa', status: 'queued', offered });
          await chat.relay();
          tried.push(await act('github', { method: 'POST', path: `/repos/${REPO}/issues/7/labels`, body: { labels: ['x'] } }));
          tried.push(await act('ronin', { method: 'POST', path: '/api/items/#27/decision', body: { decision: 'close' } }));
          tried.push(await act('pr.merge', { item: '#27' }));

          return answered('Nada nuevo desde ayer.');
        },
        async () => answered('Listo.'),
      ],
      { actions: { asking: acting.asking, news: async () => [] } },
    );

    // Act
    await chat.turn();
    await chat.turn();
    const { messages } = await listMessages(db, conversation.id, ANA);

    // Assert
    expect(tried.map((t) => Boolean(t.ok))).toEqual([false, false, false]);
    expect(tried.slice(0, 2).every((t) => t.error?.includes('solo se lee'))).toBe(true);
    const [brief, after] = agents[0]!.asked;
    expect([brief!.includes('Haz el resumen'), brief!.includes('Ya lo vi'), brief!.includes('Otra cosa')]).toEqual([true, false, false]);
    expect([after!.includes('Ya lo vi'), after!.includes('Otra cosa')]).toEqual([true, true]);
    expect(agents[0]!.told).toEqual([]);
    expect(messages.filter((m) => m.kind === 'ronin').map((m) => m.text)).toEqual(['Nada nuevo desde ayer.', 'Listo.']);
  });
});
