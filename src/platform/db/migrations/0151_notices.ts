import { sql, type Kysely } from 'kysely';

// The browser's notices (#1197): the key the installation signs them with,
// the browsers each person turned them on in, what each one chose, and what
// was already told, so that nothing is told twice.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('push_keys')
    // A single row.
    .addColumn('id', 'boolean', (c) =>
      c
        .primaryKey()
        .defaultTo(true)
        .check(sql`id`),
    )
    .addColumn('public_key', 'text', (c) => c.notNull())
    .addColumn('private_sealed', 'text', (c) => c.notNull())
    .execute();

  await db.schema
    .createTable('push_devices')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('login', 'text', (c) => c.notNull())
    // The address its browser's maker gave it, and what its messages are encrypted for.
    .addColumn('endpoint', 'text', (c) => c.notNull().unique())
    .addColumn('p256dh', 'text', (c) => c.notNull())
    .addColumn('auth', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('told_at', 'timestamptz')
    .execute();
  await db.schema.createIndex('push_devices_login').on('push_devices').column('login').execute();

  await db.schema
    .createTable('notice_people')
    .addColumn('login', 'text', (c) => c.primaryKey())
    // The kinds they turned off: a new one comes on.
    .addColumn('off', sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn('detail', 'boolean', (c) => c.notNull().defaultTo(true))
    // Since when they're told: what was there before isn't news. Null without a device.
    .addColumn('started_at', 'timestamptz')
    .execute();

  await db.schema
    .createTable('notices')
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('key', 'text', (c) => c.notNull())
    // 'skipped', 'sent' or 'failed'.
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('tries', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('notices_pkey', ['login', 'key'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('notices').execute();
  await db.schema.dropTable('notice_people').execute();
  await db.schema.dropTable('push_devices').execute();
  await db.schema.dropTable('push_keys').execute();
}
