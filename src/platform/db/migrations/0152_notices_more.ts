import { sql, type Kysely } from 'kysely';

// More of the browser's notices (#1197): the team's, off until someone wants
// them, and the repositories they leave out of those; the hours with none;
// and what of their own work they also want by email.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notice_people')
    // The team's kinds they turned on, and the repositories of the ones they get none of.
    .addColumn('wanted', sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn('repos_off', sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    // HH:MM, in the team's time zone.
    .addColumn('quiet', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('quiet_from', 'text', (c) => c.notNull().defaultTo('20:00'))
    .addColumn('quiet_to', 'text', (c) => c.notNull().defaultTo('08:00'))
    .addColumn('quiet_weekend', 'boolean', (c) => c.notNull().defaultTo(true))
    // The kinds that also go by email, and since when, as `started_at`.
    .addColumn('mail', sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn('mail_started_at', 'timestamptz')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notice_people')
    .dropColumn('wanted')
    .dropColumn('repos_off')
    .dropColumn('quiet')
    .dropColumn('quiet_from')
    .dropColumn('quiet_to')
    .dropColumn('quiet_weekend')
    .dropColumn('mail')
    .dropColumn('mail_started_at')
    .execute();
}
