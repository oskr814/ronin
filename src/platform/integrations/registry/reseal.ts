import type { Kysely } from 'kysely';
import { seal, unseal } from '@platform/crypto/sealed.js';
import type { Database } from '@platform/db/schema.js';
import { CONNECTION_CREDENTIAL_PURPOSE, PERSON_ACCOUNT_PURPOSE, previewVarPurpose, PUSH_KEY_PURPOSE, workspaceToolPurpose } from './purpose.js';

// Everything sealed with RONIN_CONNECTIONS_KEY, sealed again with another
// (scripts/rotate-key.sh). All of it or nothing: in one transaction, with
// ronin stopped. What the new key already opens stays as it is, so doing it
// again after a cut is safe.

export interface Resealed {
  moved: number;
  // Already with the new key, from a try before.
  already: number;
  // What neither key opens: it was no use before either, and stays the same.
  lost: string[];
}

export class ResealError extends Error {}

// The columns it covers, for the test that finds one it doesn't.
export const RESEALED = [
  'connections.credential_sealed',
  'person_accounts.token_sealed',
  'preview_vars.value_sealed',
  'push_keys.private_sealed',
  'workspace_tools.credential_sealed',
];

class Checked extends Error {}

// `check`: says what it would do, and changes nothing.
export async function reseal(db: Kysely<Database>, from: string, to: string, { check = false } = {}): Promise<Resealed> {
  if (!from || !to) throw new ResealError('faltan la clave actual o la nueva');
  if (from === to) throw new ResealError('la clave nueva es la misma que la actual');

  const done: Resealed = { moved: 0, already: 0, lost: [] };
  // The value under the new key, or null when it stays as it is.
  const again = (value: string, purpose: string, what: string): string | null => {
    if (unseal(value, to, purpose) !== null) {
      done.already++;
      return null;
    }
    const plain = unseal(value, from, purpose);
    if (plain === null) {
      done.lost.push(what);
      return null;
    }
    done.moved++;

    return seal(plain, to, purpose);
  };

  try {
    await db.transaction().execute(async (trx) => {
      // The disabled ones too: they may be back.
      for (const row of await trx.selectFrom('connections').select(['id', 'name', 'credential_sealed', 'config']).orderBy('id').forUpdate().execute()) {
        const credential = row.credential_sealed && again(row.credential_sealed, CONNECTION_CREDENTIAL_PURPOSE, `la conexión ${row.name}`);
        if (credential) await trx.updateTable('connections').set({ credential_sealed: credential }).where('id', '=', row.id).execute();

        // A GitHub App made and not installed yet (workspaces/github-app.ts).
        const pending = row.config.pendingApp as { sealed?: string } | undefined;
        const app = pending?.sealed && again(pending.sealed, CONNECTION_CREDENTIAL_PURPOSE, `la GitHub App sin instalar de ${row.name}`);
        if (app)
          await trx
            .updateTable('connections')
            .set({ config: JSON.stringify({ ...row.config, pendingApp: { ...pending, sealed: app } }) })
            .where('id', '=', row.id)
            .execute();
      }

      const accounts = await trx.selectFrom('person_accounts').select(['id', 'account_login', 'token_sealed']).orderBy('id').forUpdate().execute();
      for (const row of accounts) {
        const token = again(row.token_sealed, PERSON_ACCOUNT_PURPOSE, `la cuenta de GitHub ${row.account_login ?? row.id}`);
        if (token) await trx.updateTable('person_accounts').set({ token_sealed: token }).where('id', '=', row.id).execute();
      }

      for (const row of await trx.selectFrom('preview_vars').select(['repo', 'pr', 'name', 'value_sealed']).forUpdate().execute()) {
        const value = again(row.value_sealed, previewVarPurpose(row.repo, row.pr, row.name), `la variable ${row.name} de la preview de ${row.repo}#${row.pr}`);
        if (value)
          await trx
            .updateTable('preview_vars')
            .set({ value_sealed: value })
            .where('repo', '=', row.repo)
            .where('pr', '=', row.pr)
            .where('name', '=', row.name)
            .execute();
      }

      for (const row of await trx.selectFrom('workspace_tools').select(['id', 'name', 'credential_sealed']).forUpdate().execute()) {
        const credential = again(row.credential_sealed, workspaceToolPurpose(row.id), `la herramienta ${row.name}`);
        if (credential) await trx.updateTable('workspace_tools').set({ credential_sealed: credential }).where('id', '=', row.id).execute();
      }

      for (const row of await trx.selectFrom('push_keys').select('private_sealed').forUpdate().execute()) {
        const key = again(row.private_sealed, PUSH_KEY_PURPOSE, 'la clave de los avisos del navegador');
        if (key) await trx.updateTable('push_keys').set({ private_sealed: key }).execute();
      }

      // Not one opens: it isn't this database's key.
      if (done.lost.length && !done.moved && !done.already) throw new ResealError('la clave actual no abre ninguna de las credenciales guardadas');
      if (check) throw new Checked();
    });
  } catch (error) {
    if (!(error instanceof Checked)) throw error;
  }

  return done;
}
