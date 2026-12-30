import { queryRows, type PreviewDatabase } from './database.js';
import { mysqlRows, mysqlStructure } from './sheet-mysql.js';

// What an agent needs of a preview's database to write its data (#1586):
// tables, columns, constraints, enums and a couple of rows of each. Read
// with two queries and no model, in about a second. Schemas with the same
// shape (one per tenant) are told once.

type Columns = [schema: string, table: string, column: string, type: string, notNull: boolean, byDefault: string | null];
type Rules = [schema: string, table: string, rule: string];
type Enums = [schema: string, name: string, values: string[]];
export type Rows = [schema: string, table: string, count: number, rows: Array<Record<string, unknown>> | null];

export interface Structure {
  columns: Columns[];
  rules: Rules[];
  enums: Enums[];
  // Its name and version, when how the SQL is written depends on them.
  server?: string;
}

// The app's own: not Postgres's, nor an extension's.
const OWN = (oid: string) =>
  `n.nspname <> 'information_schema' and n.nspname not like 'pg\\_%' and not exists (select 1 from pg_depend x where x.objid = ${oid} and x.deptype = 'e')`;
const TABLE = `c.relkind in ('r', 'p') and not c.relispartition and ${OWN('c.oid')}`;

const STRUCTURE = `
select json_build_object(
  'columns', coalesce((
    select json_agg(json_build_array(n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)) order by n.nspname, c.relname, a.attnum)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
    where ${TABLE}), '[]'),
  'rules', coalesce((
    select json_agg(json_build_array(r.s, r.t, r.rule) order by r.s, r.t, r.k, r.rule) from (
      select n.nspname s, c.relname t, 1 k, pg_get_constraintdef(k.oid) rule
      from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
      where k.contype in ('p', 'u', 'f', 'c') and ${TABLE}
      union all
      select n.nspname, c.relname, 2, regexp_replace(pg_get_indexdef(i.indexrelid), '^CREATE UNIQUE INDEX .* USING ', 'UNIQUE INDEX ')
      from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
      where i.indisunique and ${TABLE} and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid)
      union all
      select n.nspname, c.relname, 3, 'TRIGGER ' || pg_get_triggerdef(g.oid)
      from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
      where not g.tgisinternal and ${TABLE}
    ) r), '[]'),
  'enums', coalesce((
    select json_agg(json_build_array(n.nspname, t.typname, (select json_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid)) order by n.nspname, t.typname)
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where t.typtype = 'e' and ${OWN('t.oid')}), '[]')
);`;

const SAMPLES = 2;
const VALUE_MAX = 80;
// About 40,000 tokens. Past it, the example rows go; past it without them, there's no sheet.
export const SHEET_MAX = 140_000;

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

// The schemas by their shape, each group told by its first; one a word of
// the PR or of the app's configuration names goes before the others.
export function schemaGroups(structure: Structure, mentioned = ''): string[][] {
  const shapes = new Map<string, string[]>();
  const parts = new Map<string, string[]>();
  const add = (schema: string, text: string) => parts.set(schema, [...(parts.get(schema) ?? []), unquoted(text, schema)]);
  for (const [schema, ...rest] of structure.columns) add(schema, JSON.stringify(rest));
  for (const [schema, ...rest] of structure.rules) add(schema, JSON.stringify(rest));
  for (const [schema, ...rest] of structure.enums) add(schema, JSON.stringify(rest));

  for (const [schema, lines] of parts) {
    const shape = [...lines].sort().join('\n');
    shapes.set(shape, [...(shapes.get(shape) ?? []), schema]);
  }

  const words = new Set(mentioned.toLowerCase().match(/[\p{L}\d][\p{L}\d_-]*/gu) ?? []);
  const named = (schema: string) => {
    const name = schema.toLowerCase();
    return words.has(name) || [...words].some((w) => w.length > 2 && new RegExp(`(^|[_-])${escaped(w)}$`).test(name));
  };

  return [...shapes.values()].map((group) => [...group].sort((a, b) => Number(named(b)) - Number(named(a))));
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

// Postgres quotes a schema's name only when it needs it.
const unquoted = (text: string, schema: string) => text.replaceAll('\\"', '').replaceAll(`${schema}.`, '§.');

const short = (value: unknown): unknown => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - 1)}…` : value;
};

export function renderSheet(structure: Structure, groups: string[][], rows: Rows[], samples = true): string {
  const rowsOf = new Map(rows.map(([schema, table, count, sample]) => [`${schema}.${table}`, { count, sample: sample ?? [] }]));
  const out: string[] = structure.server ? [structure.server, ''] : [];
  for (const [schema, ...same] of groups) {
    out.push(`# esquema ${quoted(schema!)}${same.length ? ` (la misma forma en: ${same.join(', ')})` : ''}`);
    for (const [s, name, values] of structure.enums) if (s === schema) out.push(`enum ${name}: ${values.join(' | ')}`);

    const tables = [...new Set(structure.columns.filter(([s]) => s === schema).map(([, table]) => table))];
    for (const table of tables) {
      const { count, sample } = rowsOf.get(`${schema}.${table}`) ?? { count: 0, sample: [] };
      out.push('', `## ${table} (${count} filas)`);
      for (const [s, t, column, type, notNull, byDefault] of structure.columns)
        if (s === schema && t === table) out.push(`- ${column} ${type}${notNull ? ' NOT NULL' : ''}${byDefault ? ` DEFAULT ${byDefault}` : ''}`);
      for (const [s, t, rule] of structure.rules) if (s === schema && t === table) out.push(`  * ${rule}`);
      if (samples)
        for (const row of sample)
          out.push(`  ej: ${JSON.stringify(Object.fromEntries(Object.entries(row).flatMap(([k, v]) => (v === null ? [] : [[k, short(v)]]))))}`);
    }
    out.push('');
  }

  return out.join('\n').trim();
}

// Null when the database has no tables, or too many to hand over.
export async function databaseSheet(dir: string, db: PreviewDatabase, mentioned = ''): Promise<string | null> {
  const structure = db.engine === 'mysql' ? await mysqlStructure(dir, db) : (await queryRows<Structure>(dir, db, STRUCTURE))[0];
  if (!structure?.columns.length) return null;

  const groups = schemaGroups(structure, mentioned);
  const told = new Set(groups.map(([schema]) => schema));
  const tables = [...new Map(structure.columns.filter(([s]) => told.has(s)).map(([s, t]) => [`${s}.${t}`, [s, t] as const])).values()];
  const rows = db.engine === 'mysql' ? await mysqlRows(dir, db, structure, tables, SAMPLES) : await postgresRows(dir, db, tables);

  const whole = renderSheet(structure, groups, rows);
  if (whole.length <= SHEET_MAX) return whole;

  const bare = renderSheet(structure, groups, rows, false);
  return bare.length <= SHEET_MAX ? bare : null;
}

const postgresRows = (dir: string, db: PreviewDatabase, tables: Array<readonly [string, string]>) =>
  queryRows<Rows>(
    dir,
    db,
    tables
      .map(([s, t]) => {
        const from = `${quoted(s)}.${quoted(t)}`;
        return `select json_build_array(${literal(s)}, ${literal(t)}, (select count(*) from ${from}), (select json_agg(row_to_json(x)) from (select * from ${from} limit ${SAMPLES}) x));`;
      })
      .join('\n'),
  );
