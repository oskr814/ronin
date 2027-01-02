import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { loginsWithDevices } from '@platform/notify/push/devices.js';
import { deliver, tellDevices, type Deliver, type Notice } from '@platform/notify/push/send.js';
import { personOf } from '@apps/api/dashboard/chat/actions/check.js';
import { foundFor, type Found } from './found.js';
import { BARE } from './kinds.js';
import { choicesOf, noteStart, noteTold, pruneNotices, toldOf, type Choices } from './store.js';
import { readWorld, worldOf, type World } from './world.js';

// The browser's notices (#1197): every few seconds, what each person who
// turned them on hasn't been told. It reads how things are, and not what
// happened: nothing is lost while the server is down, and something seen in
// the meantime isn't told.

const EVERY_MS = 15_000;
const PRUNE_EVERY_MS = 6 * 60 * 60_000;
const KEEP_DAYS = 14;
// Time for the page to say that it was seen there.
const SETTLE_MS = 10_000;
const DAY_MS = 24 * 60 * 60_000;
const TRIES = 3;
// More at once than this are told as one.
const MOST = 3;

const noticeOf = (found: Found, detail: boolean): Notice => {
  const { kind, title, body, path, tag, urgent } = found;

  return { title: detail ? title : BARE[kind], ...(detail && body ? { body } : {}), path, tag, ...(urgent ? { urgent } : {}) };
};

const together = (found: Found[]): Notice => ({
  title: `${found.length} avisos nuevos`,
  path: '/',
  tag: 'together',
  ...(found.some((one) => one.urgent) ? { urgent: true } : {}),
});

async function tell(db: Db, login: string, found: Found[], { detail }: Choices, send: Deliver): Promise<void> {
  const groups = found.length > MOST ? [{ notice: together(found), of: found }] : found.map((one) => ({ notice: noticeOf(one, detail), of: [one] }));
  for (const { notice, of } of groups) {
    const sent = await tellDevices(db, login, notice, { send });
    await noteTold(
      db,
      login,
      of.map((one) => one.key),
      sent ? 'sent' : 'failed',
    );
  }
}

async function passOf(db: Db, login: string, world: World, now: number, send: Deliver): Promise<number> {
  const { access } = await personOf(login);
  // Out of the team, or without a repository: nothing is theirs to know.
  if (!access.admin && !access.repos.length) return 0;

  const choices = await choicesOf(db, login);
  const recent = (await foundFor(db, login, access, worldOf(world, access))).filter((one) => now - Date.parse(one.at) < DAY_MS);

  // What was there when they turned them on isn't news.
  if (!choices.startedAt) {
    await noteTold(
      db,
      login,
      recent.map((one) => one.key),
      'skipped',
    );
    await noteStart(db, login, new Date(now).toISOString());

    return 0;
  }

  // A repository read after that brings what it had: but a change only waits for them once its checks end.
  const since = Date.parse(choices.startedAt);
  const settled = recent.filter((one) => now - Date.parse(one.at) >= SETTLE_MS && (one.kind === 'review' || Date.parse(one.at) >= since));
  const told = await toldOf(
    db,
    login,
    settled.map((one) => one.key),
  );
  const fresh = settled.filter((one) => {
    const last = told.get(one.key);

    return !last || (last.status === 'failed' && last.tries < TRIES);
  });
  // One turned off isn't kept for the day it's turned on.
  const off = fresh.filter((one) => choices.off.includes(one.kind));
  await noteTold(
    db,
    login,
    off.map((one) => one.key),
    'skipped',
  );
  const wanted = fresh.filter((one) => !off.includes(one));
  await tell(db, login, wanted, choices, send);

  return wanted.length;
}

export interface PassDeps {
  world?: () => Promise<World>;
  send?: Deliver;
  now?: number;
}

export async function noticesPass(db: Db, { world = readWorld, send = deliver, now = Date.now() }: PassDeps = {}): Promise<number> {
  const logins = await loginsWithDevices(db);
  if (!logins.length) return 0;

  const read = await world();
  let told = 0;
  for (const login of logins)
    try {
      told += await passOf(db, login, read, now, send);
    } catch (error) {
      log.error(`avisos: no se pudo mirar qué avisarle a ${login}`, error);
    }

  return told;
}

// In the API's own process, the one that already has the repositories read.
export function startNotices(db: Db): () => void {
  let busy = false;
  let pruned = 0;
  const pass = async () => {
    if (busy) return;
    busy = true;
    try {
      await noticesPass(db);
      if (Date.now() - pruned > PRUNE_EVERY_MS) {
        pruned = Date.now();
        await pruneNotices(db, KEEP_DAYS);
      }
    } catch (error) {
      log.error('avisos: no se pudo mirar qué hay para avisar', error);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void pass(), EVERY_MS);
  timer.unref();

  return () => clearInterval(timer);
}
