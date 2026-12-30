import { describe, expect, it } from 'vitest';
import { declarationsOf } from '../preview/code-values.js';
import { changedNothing, databaseIn } from '../preview/database.js';
import { appSettings } from '../preview/settings.js';
import { renderSheet, schemaGroups, type Structure } from '../preview/sheet.js';
import { parseDataAnswer, readAnswer } from '../preview/answer.js';

describe('parseDataAnswer', () => {
  it('splits the pieces with their screen, and what SQL cannot do', () => {
    // Arrange
    const raw = [
      '```sql',
      '-- dato: Un pedido vencido | Pedidos',
      '-- busca al cliente',
      'INSERT 1;',
      '',
      '-- dato: 20 pedidos',
      'INSERT 2;',
      '-- no: El correo: es externo',
      '-- base: Cliente demo, en Clientes',
      '```',
    ].join('\n');

    // Act
    const answer = parseDataAnswer(raw);

    // Assert
    expect(answer).toEqual({
      plan: [],
      pieces: [
        { what: 'Un pedido vencido', where: 'Pedidos', sql: '-- busca al cliente\nINSERT 1;' },
        { what: '20 pedidos', sql: 'INSERT 2;' },
      ],
      missing: ['El correo: es externo'],
      base: ['Cliente demo, en Clientes'],
      gone: [],
    });
  });

  it('reads what an adjustment changes, takes away or has to look at', () => {
    // Arrange
    const raw = '-- cambio: El pedido 7 quedó vencido | Pedidos\nUPDATE 1;\n-- quita: Pedido 7 abierto';

    // Act
    const answer = parseDataAnswer(raw);
    const look = parseDataAnswer('-- mirar: de dónde sale el error');

    // Assert
    expect(answer.pieces).toEqual([{ what: 'El pedido 7 quedó vencido', where: 'Pedidos', sql: 'UPDATE 1;', change: true }]);
    expect(answer.gone).toEqual(['Pedido 7 abierto']);
    expect(look.look).toBe('de dónde sale el error');
  });

  it('takes «nada» as nothing to write, and anything else as an error', () => {
    expect(parseDataAnswer('-- nada')).toEqual({ plan: [], pieces: [], missing: [], base: [], gone: [], nothing: true });
    expect(() => parseDataAnswer('No puedo ayudar con eso')).toThrow(/no trae datos/);
  });
});

describe('readAnswer, as it is written (#1586)', () => {
  it('has a piece whole only once the next one begins', () => {
    // Arrange
    const soFar = [
      '-- van: Un pedido vencido',
      '-- van: 8 pedidos',
      '-- dato: Un pedido vencido | Pedidos | /pedidos',
      'INSERT 1;',
      '-- dato: 8 pedidos',
      'INSERT',
    ].join('\n');

    // Act
    const { answer, open } = readAnswer(soFar);

    // Assert
    expect(answer.plan).toEqual(['Un pedido vencido', '8 pedidos']);
    expect(answer.pieces).toEqual([{ what: 'Un pedido vencido', where: 'Pedidos', path: '/pedidos', sql: 'INSERT 1;' }]);
    expect(open).toEqual({ what: '8 pedidos', sql: 'INSERT' });
  });

  it('reads how many times one runs, up to a limit', () => {
    // Act
    const { answer } = readAnswer('-- dato: 8 pedidos\n-- veces: 8\nINSERT :n;\n-- dato: muchos\n-- veces: 9000\nINSERT :n;\n-- no: nada');

    // Assert
    expect(answer.pieces).toEqual([
      { what: '8 pedidos', times: 8, sql: 'INSERT :n;' },
      { what: 'muchos', times: 50, sql: 'INSERT :n;' },
    ]);
  });

  it.each(['//otro.example.com', 'https://otro.example.com', '/\\otro.example.com', 'pedidos'])('takes no screen outside the app: %s', (path) => {
    expect(readAnswer(`-- dato: a | Pedidos | ${path}\nINSERT 1;\n-- no: b`).answer.pieces[0]).toEqual({ what: 'a', where: 'Pedidos', sql: 'INSERT 1;' });
  });
});

describe('databaseIn', () => {
  it.each([
    [{ db: { image: 'postgres:17-alpine' }, web: { image: 'nginx' } }, 'db'],
    [{ base: { image: 'registry.example.com/pgvector/pgvector:pg17' } }, 'base'],
    [{ base: { environment: { POSTGRES_PASSWORD: 'x' } } }, 'base'],
  ])('finds the Postgres of %o', (services, expected) => {
    expect(databaseIn(services)?.service).toBe(expected);
  });

  it.each([[{ db: { image: 'mongo:8' } }], [{ a: { image: 'postgres:17' }, b: { image: 'postgres:17' } }], [{ ui: { image: 'postgres-exporter:1' } }]])(
    'has none in %o',
    (services) => {
      expect(databaseIn(services)).toBeNull();
    },
  );
});

describe('the sheet', () => {
  const tenant = (name: string): Structure => ({
    columns: [
      [name, 'pedidos', 'id', 'integer', true, `nextval('${name}.pedidos_id_seq'::regclass)`],
      [name, 'pedidos', 'nota', 'text', false, null],
    ],
    rules: [[name, 'pedidos', 'PRIMARY KEY (id)']],
    enums: [[name, 'estado', ['abierto', 'vencido']]],
  });
  const both = (...all: Structure[]): Structure => ({
    columns: all.flatMap((s) => s.columns),
    rules: all.flatMap((s) => s.rules),
    enums: all.flatMap((s) => s.enums),
  });

  it('tells once the schemas with the same shape, the one named first', () => {
    // Arrange
    const structure = both(tenant('tenant_alfa'), tenant('"tenant-demo"'.replaceAll('"', '')));

    // Act
    const groups = schemaGroups(structure, 'VITE_TENANT=demo');

    // Assert
    expect(groups).toEqual([['tenant-demo', 'tenant_alfa']]);
  });

  it('keeps apart one that differs', () => {
    // Arrange
    const other = tenant('beta');
    other.columns.push(['beta', 'pedidos', 'extra', 'text', false, null]);

    // Act
    const groups = schemaGroups(both(tenant('alfa'), other));

    // Assert
    expect(groups).toEqual([['alfa'], ['beta']]);
  });

  it('writes each table with its columns, rules and short example rows', () => {
    // Arrange
    const structure = tenant('alfa');

    // Act
    const sheet = renderSheet(structure, [['alfa', 'beta']], [['alfa', 'pedidos', 9, [{ id: 1, nota: 'x'.repeat(200), otro: null }]]]);

    // Assert
    expect(sheet).toContain('# esquema "alfa" (la misma forma en: beta)');
    expect(sheet).toContain('enum estado: abierto | vencido');
    expect(sheet).toContain('## pedidos (9 filas)');
    expect(sheet).toContain('- nota text\n  * PRIMARY KEY (id)');
    expect(sheet).toContain(`"nota":"${'x'.repeat(79)}…"}`);
    expect(sheet).not.toContain('otro');
  });
});

describe('declarationsOf', () => {
  it('takes a file of enums whole, and only the enums of another', () => {
    // Arrange
    const text = ['// Con prefijo S-', 'export enum Estado {', "  Abierto = 'open',", '}', '', 'export class Pedido {}'].join('\n');

    // Act
    const whole = declarationsOf('src/pedido.enums.ts', text);
    const part = declarationsOf('src/pedido.entity.ts', text);

    // Assert
    expect(whole).toBe(text);
    expect(part).toBe("export enum Estado {\n  Abierto = 'open',\n}");
  });

  it('reads the ones of Python, by their indentation', () => {
    // Arrange
    const text = 'class Status(models.TextChoices):\n    OPEN = "open"\n\n    LATE = "late"\n\nclass Order(models.Model):\n    pass';

    // Act
    const found = declarationsOf('orders/models.py', text);

    // Assert
    expect(found).toBe('class Status(models.TextChoices):\n    OPEN = "open"\n\n    LATE = "late"');
  });
});

describe('appSettings', () => {
  it('gives what the commands fix in the environment, without what is a secret', () => {
    // Arrange
    const steps = [
      { compose: 'up' as const },
      { run: 'JWT_SECRET=a DB=postgres://u:p@localhost/x pnpm seed --only=users' },
      { start: 'cd apps/web && VITE_API=http://localhost:3000 VITE_TENANT="demo" SMTP_HOST= pnpm dev', name: 'web' },
      { start: 'VITE_TENANT=demo pnpm api', name: 'api' },
    ];

    // Act
    const settings = appSettings({ steps });

    // Assert
    expect(settings).toEqual(['VITE_API=http://localhost:3000', 'VITE_TENANT=demo']);
  });
});

describe('changedNothing', () => {
  it.each([
    ['INSERT INTO a SELECT 1;', 'INSERT 0 0', true],
    ['UPDATE a SET b = 1;', 'BEGIN\nUPDATE 0\nCOMMIT', true],
    ['UPDATE a SET b = 1; UPDATE c SET d = 1;', 'UPDATE 0\nUPDATE 2', false],
    ['INSERT INTO a VALUES (1) ON CONFLICT DO NOTHING;', 'INSERT 0 0', false],
    ['WITH x AS (INSERT INTO a VALUES (1) RETURNING id) INSERT INTO b SELECT id FROM x;', 'INSERT 0 0', false],
    ['SELECT 1;', ' 1', false],
  ])('%s → %s', (sql, output, expected) => {
    expect(changedNothing(sql, output)).toBe(expected);
  });
});
