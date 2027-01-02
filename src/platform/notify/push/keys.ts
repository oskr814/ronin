import * as webpush from 'web-push';
import { config } from '@platform/config/config.js';
import { seal, unseal } from '@platform/crypto/sealed.js';
import type { Db } from '@platform/db/db.js';
import { PUSH_KEY_PURPOSE } from '@platform/integrations/registry/purpose.js';
import { log } from '@platform/logger.js';

// The pair of keys the installation signs its notices with (#1197, VAPID):
// made the first time and kept, the private one sealed. A browser only takes
// notices signed with the key it was turned on with.

export interface PushKeys {
  publicKey: string;
  privateKey: string;
}

const secret = () => config.connectionsKey || config.dashboard.sessionSecret;

let kept: { secret: string; keys: PushKeys } | null = null;

async function readKeys(db: Db): Promise<PushKeys | 'unreadable' | null> {
  const row = await db.selectFrom('push_keys').select(['public_key', 'private_sealed']).executeTakeFirst();
  if (!row) return null;
  const privateKey = unseal(row.private_sealed, secret(), PUSH_KEY_PURPOSE);

  return privateKey ? { publicKey: row.public_key, privateKey } : 'unreadable';
}

// Null when there's nothing to seal them with.
export async function pushKeys(db: Db): Promise<PushKeys | null> {
  if (!secret()) return null;
  if (kept?.secret === secret()) return kept.keys;

  let keys = await readKeys(db);
  // Sealed with another secret: the browsers that took them can't be told anymore.
  if (keys === 'unreadable') {
    log.error('avisos: la clave con la que se firman no se puede abrir con la de .env, así que se crea otra y hay que volver a activarlos en cada dispositivo');
    await db.transaction().execute(async (trx) => {
      await trx.deleteFrom('push_keys').execute();
      await trx.deleteFrom('push_devices').execute();
    });
    keys = null;
  }
  if (!keys) {
    const made = webpush.generateVAPIDKeys();
    await db
      .insertInto('push_keys')
      .values({ public_key: made.publicKey, private_sealed: seal(made.privateKey, secret(), PUSH_KEY_PURPOSE) })
      .onConflict((oc) => oc.column('id').doNothing())
      .execute();
    // Whoever made them first.
    keys = await readKeys(db);
  }
  if (!keys || keys === 'unreadable') return null;
  kept = { secret: secret(), keys };

  return keys;
}

// For the tests, each with its own base.
export const forgetPushKeys = () => {
  kept = null;
};
