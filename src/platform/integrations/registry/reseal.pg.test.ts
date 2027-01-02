import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seal, unseal } from '@platform/crypto/sealed.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import {
  CONNECTION_CREDENTIAL_PURPOSE as CONNECTION,
  PERSON_ACCOUNT_PURPOSE as PERSON,
  previewVarPurpose,
  PUSH_KEY_PURPOSE,
  workspaceToolPurpose,
} from './purpose.js';
import { reseal, RESEALED } from './reseal.js';

const OLD = 'clave-de-antes';
const NEW = 'clave-nueva';
const TOOL_ID = '00000000-0000-4000-8000-000000000001';
const VAR = previewVarPurpose('northwind/shoppingcart', 7, 'API_KEY');

it('covers every column that keeps something sealed', () => {
  const schema = readFileSync(join(import.meta.dirname, '..', '..', 'db', 'schema.ts'), 'utf8');

  const sealed = [...schema.matchAll(/^ {2}(\w*sealed\w*)[?]?:/gm)].map((m) => m[1]);

  expect(sealed.sort()).toEqual(RESEALED.map((c) => c.split('.')[1]).sort());
});

describe.skipIf(!TEST_DATABASE_URL)('sealing again with another key', () => {
  let db: Db;
  let drop: () => Promise<void>;

  const connection = (name: string, sealed: string | null, more: object = {}) =>
    db
      .insertInto('connections')
      .values({
        integration: 'github',
        name,
        roles: ['code'],
        actor_profile: 'service_account',
        credential_kind: 'token',
        credential_sealed: sealed,
        ...more,
      } as never)
      .execute();

  // Everything kept, opened with a key: null where it doesn't open.
  async function openedWith(key: string) {
    const connections = await db.selectFrom('connections').select(['credential_sealed', 'config']).orderBy('name').execute();
    const accounts = await db.selectFrom('person_accounts').select('token_sealed').execute();
    const vars = await db.selectFrom('preview_vars').select('value_sealed').execute();

    const tools = await db.selectFrom('workspace_tools').select(['id', 'credential_sealed']).execute();
    const push = await db.selectFrom('push_keys').select('private_sealed').execute();

    return [
      ...connections.map((c) => c.credential_sealed && unseal(c.credential_sealed, key, CONNECTION)),
      ...connections.flatMap((c) => {
        const app = c.config.pendingApp as { sealed: string } | undefined;
        return app ? [unseal(app.sealed, key, CONNECTION)] : [];
      }),
      ...accounts.map((a) => unseal(a.token_sealed, key, PERSON)),
      ...vars.map((v) => unseal(v.value_sealed, key, VAR)),
      ...tools.map((t) => unseal(t.credential_sealed, key, workspaceToolPurpose(t.id))),
      ...push.map((p) => unseal(p.private_sealed, key, PUSH_KEY_PURPOSE)),
    ];
  }

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['push_keys', 'workspace_tools', 'workspaces', 'preview_vars', 'person_accounts', 'connections', 'users'] as const)
      await db.deleteFrom(table).execute();
    await db
      .insertInto('push_keys')
      .values({ public_key: 'pública', private_sealed: seal('push', OLD, PUSH_KEY_PURPOSE) })
      .execute();
    await connection('a', seal('gh-token', OLD, CONNECTION), { disabled_at: new Date().toISOString() });
    await connection('b', null, { config: JSON.stringify({ login: 'ronin', pendingApp: { slug: 'app', sealed: seal('pem', OLD, CONNECTION) } }) });
    const { id } = await db.insertInto('users').values({ name: 'Ana', login: 'ana' }).returning('id').executeTakeFirstOrThrow();
    await db
      .insertInto('person_accounts')
      .values({ user_id: id, integration: 'github', site: '', account_id: '7', account_login: 'ana', token_sealed: seal('ghp_ana', OLD, PERSON) } as never)
      .execute();
    await db
      .insertInto('preview_vars')
      .values({ repo: 'northwind/shoppingcart', pr: 7, name: 'API_KEY', value_sealed: seal('v', OLD, VAR), set_by: 'ana' })
      .execute();
    const workspace = await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('workspace_tools')
      .values({
        id: TOOL_ID,
        workspace_id: workspace.id,
        kind: 'sentry',
        slug: 'sentry',
        name: 'Sentry',
        base_url: 'https://sentry.example.com',
        auth: '{"type":"bearer"}',
        credential_sealed: seal('sntrys', OLD, workspaceToolPurpose(TOOL_ID)),
        paths: '[]',
        created_by: 'ana',
      })
      .execute();
  });

  it('leaves all of it under the new key and nothing under the old one, and once more changes nothing', async () => {
    const first = await reseal(db, OLD, NEW);
    const again = await reseal(db, OLD, NEW);

    expect(first).toEqual({ moved: 6, already: 0, lost: [] });
    expect(again).toEqual({ moved: 0, already: 6, lost: [] });
    expect(await openedWith(NEW)).toEqual(['gh-token', null, 'pem', 'ghp_ana', 'v', 'sntrys', 'push']);
    expect(await openedWith(OLD)).toEqual([null, null, null, null, null, null, null]);
    expect((await db.selectFrom('connections').select('config').where('name', '=', 'b').executeTakeFirstOrThrow()).config).toMatchObject({
      login: 'ronin',
      pendingApp: { slug: 'app' },
    });
  });

  it('only says it with check', async () => {
    const said = await reseal(db, OLD, NEW, { check: true });

    expect(said.moved).toBe(6);
    expect(await openedWith(OLD)).toEqual(['gh-token', null, 'pem', 'ghp_ana', 'v', 'sntrys', 'push']);
  });

  it('names what neither opens and leaves it, but refuses a key that opens nothing', async () => {
    await connection('c', seal('perdido', 'otra-clave', CONNECTION));

    await expect(reseal(db, 'equivocada', NEW)).rejects.toThrow(/no abre ninguna/);
    const done = await reseal(db, OLD, NEW);

    expect(done).toEqual({ moved: 6, already: 0, lost: ['la conexión c'] });
  });

  it('refuses the same key, or none', async () => {
    await expect(reseal(db, OLD, OLD)).rejects.toThrow(/es la misma/);
    await expect(reseal(db, OLD, '')).rejects.toThrow(/faltan/);
  });
});
