import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { hostname } from 'node:os';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { closeCommand, databaseDown } from './close.js';
import { closeGoneCommands, createCommand, getCommand, INTERRUPTED, noteWorker, requeueCommand, startCommand, startStage } from './store.js';
import { commandsIn } from './worker.js';

const down = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });

// A process that isn't there anymore, killed as in the issue.
async function killedPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  child.kill('SIGKILL');
  await once(child, 'exit');

  return child.pid!;
}

describe.skipIf(!TEST_DATABASE_URL)('a command whose process is gone (#1585)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('commands').execute();
  });

  const ask = () => createCommand(db, { repo: 'acme/web', number: 12, kind: 'resolve-conflicts', requestedBy: 'ana-dev', dedupeKey: 'conflicts:acme/web#12' });
  const elsewhere = (id: string, seenAt: Date) =>
    db
      .updateTable('commands')
      .set({ worker_host: `not-${hostname()}`, worker_mark: 'other-boot:1', worker_seen_at: seenAt.toISOString() })
      .where('id', '=', id)
      .execute();

  it('is closed as failed, with why, and what it was doing ends', async () => {
    const { command } = await ask();
    await startCommand(db, command.id);
    await startStage(db, command.id, { kind: 'app-up', text: 'Levantando' });
    await noteWorker(db, command.id, await killedPid());

    const closed = await closeGoneCommands(db);

    expect(closed.map((c) => c.id)).toEqual([command.id]);
    const after = await getCommand(db, command.id);
    expect(after).toMatchObject({ status: 'failed', error: INTERRUPTED, stages: [{ error: INTERRUPTED }] });
    expect(after!.stages[0]!.endedAt).not.toBeNull();
    expect(after!.finishedAt).not.toBeNull();
    expect(after!.messages.at(-1)!.text).toBe(INTERRUPTED);
  });

  it('gives a new one to whoever asks again', async () => {
    const { command } = await ask();
    await startCommand(db, command.id);
    await noteWorker(db, command.id, await killedPid());

    const again = await ask();

    expect(again.existing).toBe(false);
    expect(again.command.id).not.toBe(command.id);
    expect(await getCommand(db, command.id)).toMatchObject({ status: 'failed' });
  });

  it('is closed too when it died before starting', async () => {
    const { command } = await ask();
    await noteWorker(db, command.id, await killedPid());

    expect(await closeGoneCommands(db)).toHaveLength(1);
    expect(await getCommand(db, command.id)).toMatchObject({ status: 'failed' });
  });

  it('stays, and is the one given, while its process lives', async () => {
    const { command } = await ask();
    await startCommand(db, command.id);

    const again = await ask();

    expect(again).toMatchObject({ existing: true, command: { id: command.id } });
    expect(await closeGoneCommands(db)).toEqual([]);
    expect(await getCommand(db, command.id)).toMatchObject({ status: 'running' });
  });

  it('stays while it waits without a process, also when it went back to waiting', async () => {
    const { command } = await ask();
    expect(await closeGoneCommands(db)).toEqual([]);
    await startCommand(db, command.id);
    await noteWorker(db, command.id, await killedPid());

    await requeueCommand(db, command.id);

    expect(await closeGoneCommands(db)).toEqual([]);
    expect(await getCommand(db, command.id)).toMatchObject({ status: 'queued' });
  });

  it("isn't gone by its pid when it's of another machine, only once it's been silent", async () => {
    const { command } = await ask();
    await startCommand(db, command.id);
    await noteWorker(db, command.id, await killedPid());
    await elsewhere(command.id, new Date());

    expect(await closeGoneCommands(db)).toEqual([]);
    await elsewhere(command.id, new Date(Date.now() - 60 * 60_000));

    expect(await closeGoneCommands(db)).toHaveLength(1);
  });

  it('from before its process was kept is closed after a day', async () => {
    const { command } = await ask();
    const since = (hours: number) =>
      db
        .updateTable('commands')
        .set({ status: 'running', started_at: new Date(Date.now() - hours * 60 * 60_000).toISOString() })
        .where('id', '=', command.id)
        .execute();

    await since(2);
    expect(await closeGoneCommands(db)).toEqual([]);
    await since(25);

    expect(await closeGoneCommands(db)).toHaveLength(1);
  });

  it('is closed once the database answers again', async () => {
    const { command } = await ask();
    await startCommand(db, command.id);
    let failures = 2;
    const flaky = new Proxy(db, {
      get(target, key) {
        if (key === 'updateTable' && failures-- > 0) throw down();
        const value = Reflect.get(target, key, target) as unknown;

        return typeof value === 'function' ? (value.bind(target) as unknown) : value;
      },
    });

    await closeCommand(flaky, command.id, {}, [1, 1, 1]);

    expect(await getCommand(db, command.id)).toMatchObject({ status: 'done', error: null });
  });

  it('gives up when the database never answers, or when the failure is of the query', async () => {
    let tries = 0;
    const broken = (error: Error) =>
      new Proxy(db, {
        get() {
          tries++;
          throw error;
        },
      });

    await expect(closeCommand(broken(down()), '1', {}, [1, 1])).rejects.toThrow('ECONNREFUSED');
    expect(tries).toBe(3);
    await expect(closeCommand(broken(new Error('mal escrita')), '1', {}, [1, 1])).rejects.toThrow('mal escrita');
    expect(tries).toBe(4);
  });
});

describe('databaseDown', () => {
  it.each(['ECONNREFUSED', '57P03', '53100', '08006'])('is, with %s', (code) => {
    expect(databaseDown(Object.assign(new Error('x'), { code }))).toBe(true);
  });

  it.each(['23505', '42703'])("isn't, with %s", (code) => {
    expect(databaseDown(Object.assign(new Error('x'), { code }))).toBe(false);
  });
});

describe('commandsIn', () => {
  it("reads them from any worker's request", () => {
    expect(commandsIn({ command: '3' })).toEqual(['3']);
    expect(commandsIn({ trigger: { commentIds: [9], commands: [4, 5] } })).toEqual(['4', '5']);
    expect(commandsIn({ repo: 'acme/web' })).toEqual([]);
    expect(commandsIn(null)).toEqual([]);
  });
});
