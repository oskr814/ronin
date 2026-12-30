import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0143_shown_types.ts (#1615): a GitHub connection that had a
// parent issue as a project keeps them so; the rest start with the default.
describe.skipIf(!TEST_DATABASE_URL)('the parent issues there were', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('go on being projects only where one was, with the rest of the settings as they were', async () => {
    // Arrange
    const migration = await import('./migrations/0143_shown_types.js');
    await migration.down(db as never);
    const connect = async (integration: string, name: string, config: object) =>
      (
        await db
          .insertInto('connections')
          .values({ integration, name, roles: ['issues'], config: JSON.stringify(config) })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const had = await connect('github', 'con uno', { login: 'ronin', issues: { webhooks: false } });
    const bare = await connect('github', 'sin ajustes', {});
    const none = await connect('github', 'sin ninguno', {});
    const jira = await connect('jira', 'JIRA', {});
    const { id: workspace } = await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const [connection, kind] of [
      [had, 'parent'],
      [bare, 'parent'],
      [none, 'milestone'],
      [jira, 'epic'],
    ] as const)
      await sql`insert into tracker_projects (workspace_id, connection_id, external_id, kind, title, url, repo, children, read_at)
        values (${workspace}, ${connection}, ${kind}, ${kind}, 'Checkout', '', 'northwind/shoppingcart', '[]', now())`.execute(db);

    // Act
    await migration.up(db as never);

    // Assert
    const rows = await db.selectFrom('connections').select(['id', 'config']).execute();
    const configs = Object.fromEntries(rows.map((r) => [r.id, r.config]));
    expect(configs[had]).toEqual({ login: 'ronin', issues: { webhooks: false, types: { parent: 'project' } } });
    expect(configs[bare]).toEqual({ issues: { types: { parent: 'project' } } });
    expect(configs[none]).toEqual({});
    expect(configs[jira]).toEqual({});
    const stale = await db.selectFrom('tracker_projects').select('kind').where('stale', '=', true).execute();
    expect(stale.map((r) => r.kind)).toEqual(['epic']);
  });
});
