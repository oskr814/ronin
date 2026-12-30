import { beforeEach, describe, expect, it, vi } from 'vitest';

const stackQuery = vi.fn();
vi.mock('@domains/runtime/services.js', () => ({ stackQuery: (...args: unknown[]) => stackQuery(...args) }));

const { databaseIn, runPiece } = await import('../preview/database.js');
const { mysqlChangedNothing, mysqlError, withTurn } = await import('../preview/mysql.js');
const { databaseSheet } = await import('../preview/sheet.js');
const { shortError } = await import('../preview/load.js');

const db = { service: 'db', engine: 'mysql' as const };

// As the client prints each statement with -vv.
const ran = (statement: string, result: string) => `--------------\n${statement}\n--------------\n\nQuery OK, ${result}\n\n`;

beforeEach(() => stackQuery.mockReset());

describe('databaseIn, with a MySQL', () => {
  it.each([
    [
      { db: { image: 'mysql:8.0' }, web: { image: 'nginx' } },
      { service: 'db', engine: 'mysql' },
    ],
    [{ base: { image: 'registry.example.com/library/mariadb:11.4' } }, { service: 'base', engine: 'mysql' }],
    [{ base: { environment: { MYSQL_ROOT_PASSWORD: 'x' } } }, { service: 'base', engine: 'mysql' }],
    [
      { a: { image: 'mysql:8' }, b: { image: 'postgres:17' } },
      { service: 'b', engine: 'postgres' },
    ],
    [{ a: { image: 'mysql:8' }, b: { image: 'mariadb:11' } }, null],
    [{ api: { environment: { MYSQL_PASSWORD: 'x' } } }, null],
  ])('of %o takes %o', (services, expected) => {
    expect(databaseIn(services)).toEqual(expected);
  });
});

describe('withTurn', () => {
  it.each([
    ["INSERT INTO a VALUES (:n, CONCAT('P-', :n));", "INSERT INTO a VALUES (3, CONCAT('P-', 3));"],
    ["SELECT :'n';", "SELECT '3';"],
    ["SELECT 'a:n', 'it''s :n', 'x\\' :n', :n;", "SELECT 'a:n', 'it''s :n', 'x\\' :n', 3;"],
    ["-- va el :n, don't\nSELECT :n, :nombre;", "-- va el :n, don't\nSELECT 3, :nombre;"],
  ])('%s', (sql, expected) => {
    expect(withTurn(sql, 3)).toBe(expected);
  });
});

describe('mysqlChangedNothing', () => {
  const begin = ran('START TRANSACTION', '0 rows affected');

  it.each([
    ['UPDATE that finds nothing', 'UPDATE a SET b = 1', '0 rows affected\nRows matched: 0  Changed: 0  Warnings: 0', true],
    ['UPDATE that leaves it as it was', 'UPDATE a SET b = 1', '0 rows affected\nRows matched: 1  Changed: 0  Warnings: 0', false],
    ['INSERT … SELECT of nothing', '-- busca\nINSERT INTO a SELECT 1', '0 rows affected\nRecords: 0  Duplicates: 0  Warnings: 0', true],
    ['INSERT that went in', 'INSERT INTO a VALUES (1)', '1 row affected', false],
    ['INSERT IGNORE of one there', 'INSERT IGNORE INTO a VALUES (1)', '0 rows affected', false],
    ['only a SET', 'SET @a = 1', '0 rows affected', false],
  ])('%s', (_, sql, result, expected) => {
    expect(mysqlChangedNothing(sql, begin + ran(sql, result))).toBe(expected);
  });
});

describe('runPiece, in a MySQL', () => {
  it('goes in a transaction, with its turn', async () => {
    // Arrange
    stackQuery.mockResolvedValue({ exitCode: 0, output: ran('INSERT INTO a VALUES (2)', '1 row affected') });

    // Act
    const result = await runPiece('/w', db, 'INSERT INTO a VALUES (:n)', 2);

    // Assert
    expect(result).toEqual({ ok: true });
    expect(stackQuery.mock.calls[0]![3]).toMatch(/START TRANSACTION; INSERT INTO a VALUES \(2\)\n;\nCOMMIT;\n$/);
  });

  it('gives the error, not the statements printed before it', async () => {
    // Arrange
    const error = "ERROR 1062 (23000) at line 2: Duplicate entry '1' for key 'a.PRIMARY'";
    stackQuery.mockResolvedValue({
      exitCode: 1,
      output: `${ran('INSERT INTO a VALUES (1)', '1 row affected')}--------------\nINSERT\n--------------\n\n${error}\n`,
    });

    // Act
    const result = await runPiece('/w', db, 'INSERT INTO a VALUES (1);\nINSERT INTO a VALUES (1);');

    // Assert
    expect(result).toEqual({ ok: false, error });
    expect(shortError(error)).toBe("Duplicate entry '1' for key 'a.PRIMARY'");
    expect(mysqlError(`${error}\n--------------\nINSERT\n--------------\n\nBye`)).toBe(error);
    expect(mysqlError('sin conexión\n')).toBe('sin conexión');
  });
});

describe('databaseSheet, of a MySQL', () => {
  it('tells its version, tables, rules and example rows', async () => {
    // Arrange
    const lines = (...rows: unknown[]) => ({ exitCode: 0, output: rows.map((r) => JSON.stringify(r)).join('\n') });
    stackQuery
      .mockResolvedValueOnce(
        lines(
          ['version', '11.4.2-MariaDB'],
          ['column', 'tienda', 'pedidos', 'id', 'binary(16)', 1, null],
          ['column', 'tienda', 'pedidos', 'estado', "enum('abierto','vencido')", 0, 'NULL'],
          ['rule', 'tienda', 'pedidos', 'PRIMARY KEY (id)'],
        ),
      )
      .mockResolvedValueOnce(lines(['count', 'tienda', 'pedidos', 7], ['row', 'tienda', 'pedidos', { id: '0xAB', estado: 'abierto' }]));

    // Act
    const sheet = await databaseSheet('/w', db);

    // Assert
    expect(sheet).toBe(
      [
        'MariaDB 11.4.2-MariaDB',
        '',
        '# esquema "tienda"',
        '',
        '## pedidos (7 filas)',
        '- id binary(16) NOT NULL',
        "- estado enum('abierto','vencido')",
        '  * PRIMARY KEY (id)',
        '  ej: {"id":"0xAB","estado":"abierto"}',
      ].join('\n'),
    );
    expect(stackQuery.mock.calls[1]![3]).toContain("concat('0x', hex(left(`id`, 40)))");
  });
});
