import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { loginsWithDevices } from '@platform/notify/push/devices.js';
import { deliver, tellDevices, type Deliver, type Notice } from '@platform/notify/push/send.js';
import { personOf } from '@apps/api/dashboard/chat/actions/check.js';
import { foundFor, type Found } from './found.js';
import { BARE, isTeamKind } from './kinds.js';
import { mailOwn, type SendMail } from './own-mail.js';
import { quietAt } from './quiet.js';
import { choicesOf, loginsWithMail, noteStart, noteTold, pruneNotices, type Choices } from './store.js';
import { untold } from './untold.js';
import { readWorld, worldOf, type World } from './world.js';

// The notices (#1197): every few seconds, what each person who turned them on
// hasn't been told. It reads how things are, and not what happened: nothing is
// lost while the server is down, and something seen in the meantime isn't told.

const EVERY_MS = 15_000;
const PRUNE_EVERY_MS = 6 * 60 * 60_000;
const KEEP_DAYS = 14;
// Time for the page to say that it was seen there.
const SETTLE_MS = 10_000;
const DAY_MS = 24 * 60 * 60_000;
// What waited for the quiet hours to end: a weekend, and the night before.
const HELD_MS = 4 * DAY_MS;
// More at once than this are told as one.
const MOST = 3;

const keyOf = (found: Found) => found.key;

const noticeOf = (found: Found, detail: boolean): Notice => {
  const { kind, title, body, path, tag, urgent } = found;

  return { title: detail ? title : BARE[kind], ...(detail && body ? { body } : {}), path, tag, ...(urgent ? { urgent } : {}) };
};

const together = (found: Found[], title: string, detail: boolean): Notice => ({
  title,
  ...(detail ? { body: found.map((one) => one.title).join(' · ') } : {}),
  path: '/',
  tag: 'together',
  ...(found.some((one) => one.urgent) ? { urgent: true } : {}),
});

interface Group {
  notice: Notice;
  of: Found[];
}

// What waited for the quiet hours to end goes as one; the rest one by one, unless they're many.
function groupsOf(found: Found[], held: Set<Found>, detail: boolean): Group[] {
  const waited = found.filter((one) => held.has(one));
  const now = found.filter((one) => !held.has(one));
  const one = (each: Found): Group => ({ notice: noticeOf(each, detail), of: [each] });

  return [
    ...(waited.length > 1 ? [{ notice: together(waited, `${waited.length} avisos mientras no estabas`, detail), of: waited }] : waited.map(one)),
    ...(now.length > MOST ? [{ notice: together(now, `${now.length} avisos nuevos`, detail), of: now }] : now.map(one)),
  ];
}

async function pushTo(db: Db, login: string, recent: Found[], choices: Choices, now: number, send: Deliver): Promise<number> {
  // What was there when they turned them on isn't news.
  if (!choices.startedAt) {
    await noteTold(db, login, recent.map(keyOf), 'skipped');
    await noteStart(db, login, new Date(now).toISOString());

    return 0;
  }

  // A repository read after that brings what it had: but a change only waits for them once its checks end.
  const since = Date.parse(choices.startedAt);
  const settled = recent.filter((one) => now - Date.parse(one.at) >= SETTLE_MS && (one.kind === 'review' || Date.parse(one.at) >= since));
  const fresh = await untold(db, login, settled, keyOf);
  // One turned off isn't kept for the day it's turned on.
  const isOff = (one: Found) => !choices.kinds[one.kind] || (isTeamKind(one.kind) && one.repo !== undefined && choices.reposOff.includes(one.repo));
  await noteTold(db, login, fresh.filter(isOff).map(keyOf), 'skipped');

  const quiet = (at: number) => quietAt(choices.quiet, at, config.timezone);
  const comesAnyway = (one: Found) => one.kind === 'urgent' || (one.asked !== undefined && quiet(Date.parse(one.asked)));
  const wanted = fresh.filter((one) => !isOff(one) && (!quiet(now) || comesAnyway(one)));
  const held = new Set(quiet(now) ? [] : wanted.filter((one) => quiet(Date.parse(one.at)) && !comesAnyway(one)));
  for (const { notice, of } of groupsOf(wanted, held, choices.detail)) {
    const sent = await tellDevices(db, login, notice, { send });
    await noteTold(db, login, of.map(keyOf), sent ? 'sent' : 'failed');
  }

  return wanted.length;
}

interface Ways {
  push: boolean;
  mail: boolean;
}

async function passOf(db: Db, login: string, ways: Ways, world: World, now: number, { send = deliver, mail }: PassDeps): Promise<number> {
  const { access } = await personOf(login);
  // Out of the team, or without a repository: nothing is theirs to know.
  if (!access.admin && !access.repos.length) return 0;

  const choices = await choicesOf(db, login);
  const theirs = worldOf(world, access);
  const found = await foundFor(db, login, access, theirs, (kind) => ways.push && choices.kinds[kind]);
  const recent = found.filter((one) => {
    const at = Date.parse(one.at);

    return now - at < DAY_MS || (now - at < HELD_MS && quietAt(choices.quiet, at, config.timezone));
  });

  const pushed = ways.push ? await pushTo(db, login, recent, choices, now, send) : 0;
  const mailed = ways.mail ? await mailOwn(db, login, recent, choices, theirs.entries, now, mail) : 0;

  return pushed + mailed;
}

export interface PassDeps {
  world?: () => Promise<World>;
  send?: Deliver;
  mail?: SendMail;
  now?: number;
}

export async function noticesPass(db: Db, deps: PassDeps = {}): Promise<number> {
  const { world = readWorld, now = Date.now() } = deps;
  const [push, mail] = await Promise.all([loginsWithDevices(db), loginsWithMail(db)]);
  const logins = [...new Set([...push, ...mail])];
  if (!logins.length) return 0;

  const read = await world();
  let told = 0;
  for (const login of logins)
    try {
      told += await passOf(db, login, { push: push.includes(login), mail: mail.includes(login) }, read, now, deps);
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
