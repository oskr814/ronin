import { describe, expect, it } from 'vitest';
import { declarationsOf } from '../preview/code-values.js';
import { databaseIn } from '../preview/database.js';
import { renderSheet, schemaGroups, type Structure } from '../preview/sheet.js';
import { appSettings, parseDataAnswer } from '../preview/write.js';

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
      pieces: [
        { what: 'Un pedido vencido', where: 'Pedidos', sql: '-- busca al cliente\nINSERT 1;' },
        { what: '20 pedidos', sql: 'INSERT 2;' },
      ],
      missing: ['El correo: es externo'],
      base: ['Cliente demo, en Clientes'],
    });
  });

  it('takes «nada» as nothing to write, and anything else as an error', () => {
    expect(parseDataAnswer('-- nada')).toEqual({ pieces: [], missing: [], base: [] });
    expect(() => parseDataAnswer('No puedo ayudar con eso')).toThrow(/no trae datos/);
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

  it.each([[{ db: { image: 'mysql:8' } }], [{ a: { image: 'postgres:17' }, b: { image: 'postgres:17' } }], [{ ui: { image: 'postgres-exporter:1' } }]])(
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
  it('gives the environment of the app, without what its name says is a secret', () => {
    // Arrange
    const steps = [
      { run: 'x', env: { VITE_TENANT: 'demo', JWT_SECRET: 'a', DATABASE_URL: 'b' } },
      { start: 'y', env: { VITE_TENANT: 'demo' } },
    ] as never;

    // Act
    const settings = appSettings({ steps });

    // Assert
    expect(settings).toEqual(['VITE_TENANT=demo']);
  });
});
