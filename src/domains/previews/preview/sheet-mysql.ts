import { queryRows, type PreviewDatabase } from './database.js';
import type { Rows, Structure } from './sheet.js';

// The shape of a MySQL or a MariaDB, for the sheet (sheet.ts). A row for each
// thing and not one JSON with all of it: MariaDB cuts its JSON_ARRAYAGG. An
// enum is in the type of its column.

type Told = ['version', string] | ['column', ...Structure['columns'][number]] | ['rule', ...Structure['rules'][number]];

const own = (column: string) => `${column} not in ('mysql', 'information_schema', 'performance_schema', 'sys')`;

// The CHECKs are only in MySQL 8.0.16 and in MariaDB 10.2.22, each with its
// own columns: a comment that only that server runs.
const STRUCTURE = `
select json_array('version', version());
select json_array('column', c.table_schema, c.table_name, c.column_name, concat(c.column_type, if(c.extra = '', '', concat(' ', c.extra))), c.is_nullable = 'NO', c.column_default)
from information_schema.columns c join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
where t.table_type = 'BASE TABLE' and ${own('c.table_schema')}
order by c.table_schema, c.table_name, c.ordinal_position;
select json_array('rule', s.table_schema, s.table_name, concat(if(s.index_name = 'PRIMARY', 'PRIMARY KEY', 'UNIQUE'), ' (', group_concat(coalesce(s.column_name, 'expresión') order by s.seq_in_index separator ', '), ')'))
from information_schema.statistics s
where s.non_unique = 0 and ${own('s.table_schema')}
group by s.table_schema, s.table_name, s.index_name
order by s.table_schema, s.table_name, s.index_name <> 'PRIMARY', s.index_name;
select json_array('rule', k.table_schema, k.table_name, concat('FOREIGN KEY (', group_concat(k.column_name order by k.ordinal_position separator ', '), ') REFERENCES ',
  if(k.referenced_table_schema = k.table_schema, '', concat(k.referenced_table_schema, '.')), k.referenced_table_name, '(', group_concat(k.referenced_column_name order by k.ordinal_position separator ', '), ')'))
from information_schema.key_column_usage k
where k.referenced_table_name is not null and ${own('k.table_schema')}
group by k.table_schema, k.table_name, k.constraint_name, k.referenced_table_schema, k.referenced_table_name
order by k.table_schema, k.table_name, k.constraint_name;
select json_array('rule', g.event_object_schema, g.event_object_table, concat('TRIGGER ', g.action_timing, ' ', g.event_manipulation, ' ', left(g.action_statement, 500)))
from information_schema.triggers g
where ${own('g.event_object_schema')}
/*!80016 union all
select json_array('rule', t.table_schema, t.table_name, concat('CHECK ', k.check_clause))
from information_schema.check_constraints k
join information_schema.table_constraints t on t.constraint_schema = k.constraint_schema and t.constraint_name = k.constraint_name and t.constraint_type = 'CHECK'
where ${own('t.table_schema')} */
/*M!100222 union all
select json_array('rule', k.constraint_schema, k.table_name, concat('CHECK (', k.check_clause, ')'))
from information_schema.check_constraints k
where ${own('k.constraint_schema')} */;`;

export async function mysqlStructure(dir: string, db: PreviewDatabase): Promise<Structure> {
  const structure: Structure = { columns: [], rules: [], enums: [] };
  for (const row of await queryRows<Told>(dir, db, STRUCTURE)) {
    if (row[0] === 'version') structure.server = /mariadb/i.test(row[1]) ? `MariaDB ${row[1]}` : `MySQL ${row[1]}`;
    else if (row[0] === 'rule') structure.rules.push([row[1], row[2], row[3]]);
    else {
      const [, schema, table, column, type, notNull, byDefault] = row;
      // MariaDB writes the default that isn't there.
      structure.columns.push([schema, table, column, type, Boolean(notNull), byDefault === 'NULL' ? null : byDefault]);
    }
  }

  return structure;
}

const quoted = (name: string) => `\`${name.replaceAll('`', '``')}\``;
const literal = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;

// A value that fits in JSON, and no longer than what the sheet tells of it.
function valueOf(column: string, type: string): string {
  const name = quoted(column);
  if (/^(tiny|medium|long)?blob|^(var)?binary|^vector/i.test(type)) return `concat('0x', hex(left(${name}, 40)))`;
  if (/^bit/i.test(type)) return `${name} + 0`;
  if (/^(geom|point|linestring|polygon|multi)/i.test(type)) return `left(st_astext(${name}), 100)`;

  return /^((var)?char|(tiny|medium|long)?text)/i.test(type) ? `left(${name}, 100)` : name;
}

type Sampled = [kind: 'count' | 'row', schema: string, table: string, value: number | Record<string, unknown>];

export async function mysqlRows(
  dir: string,
  db: PreviewDatabase,
  structure: Structure,
  tables: Array<readonly [string, string]>,
  samples: number,
): Promise<Rows[]> {
  const sql = tables.map(([s, t]) => {
    const from = `${quoted(s)}.${quoted(t)}`;
    const values = structure.columns.filter(([cs, ct]) => cs === s && ct === t).map(([, , column, type]) => `${literal(column)}, ${valueOf(column, type)}`);
    const name = `${literal(s)}, ${literal(t)}`;

    return `select json_array('count', ${name}, count(*)) from ${from};\nselect json_array('row', ${name}, json_object(${values.join(', ')})) from ${from} limit ${samples};`;
  });

  const rows = new Map<string, Rows>();
  for (const [kind, schema, table, value] of await queryRows<Sampled>(dir, db, sql.join('\n'))) {
    if (kind === 'count') rows.set(`${schema}.${table}`, [schema, table, value as number, []]);
    else rows.get(`${schema}.${table}`)?.[3]?.push(value as Record<string, unknown>);
  }

  return [...rows.values()];
}
