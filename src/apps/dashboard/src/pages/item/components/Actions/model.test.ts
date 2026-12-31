// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { confirmLabel, hintVerb, saidText } from './model.js';

// What approving a spec says it leaves in its tracker (#1141): what groups its parts, with the spec in it.
describe('approving a spec', () => {
  const approve = { id: 'spec-approve', opens: 'spec-approve' } as never;
  const said = (tracker: string) => saidText(approve, { me: 'ana-dev', tracker, pr: 'pull request', repo: 'acme/tienda', typed: '' });

  it('names the project of Linear, the epic of JIRA and the issue of GitHub', () => {
    // Act
    const texts = ['Linear', 'JIRA', 'GitHub'].map(said);

    // Assert
    expect(texts[0]).toBe(
      'Como ana-dev, lo apruebas: queda fijo. Se crea un proyecto en Linear con el spec en sus documentos, el issue pasa al proyecto y ahí se arman sus partes, una por sub-issue',
    );
    expect(texts[1]).toContain('crea en JIRA el épico de sus partes, con el spec en su descripción');
    expect(texts[2]).toContain('El spec queda al final del issue y sus partes se arman en GitHub');
  });
});

describe('starting again the work of an approved spec', () => {
  it('says what it does, not that it comments or closes', () => {
    // Arrange
    const retry = { id: 'retry-spec', label: 'Volver a intentar' } as never;

    // Act
    const said = saidText(retry, { me: 'ana-dev', tracker: 'Linear', pr: 'pull request', repo: 'acme/tienda', typed: '' });

    // Assert
    expect(said).toContain('Como ana-dev, vuelves a intentarlo con el spec aprobado. Se crea un proyecto en Linear');
    expect([confirmLabel(retry), hintVerb(retry)]).toEqual(['Volver a intentar', 'volver a intentar']);
  });
});

describe("a spec's dialogs", () => {
  const dialog = (opens: string, label: string) => ({ id: opens === 'spec' ? 'spec' : 'approve-spec', opens, label, target: 41 }) as never;

  it('say what they do, not that they comment', () => {
    // Arrange
    const actions = [dialog('spec-approve', 'Aprobar el spec'), dialog('spec', 'Pedir un spec'), dialog('spec', 'Convertir en spec')];

    // Act
    const said = actions.map((a) => [confirmLabel(a), hintVerb(a)]);

    // Assert
    expect(said).toEqual([
      ['Aprobar el spec', 'aprobar'],
      ['Pedir un spec', 'pedir'],
      ['Convertir en spec', 'pedir'],
    ]);
  });
});

// Delegating an issue of another tracker: its context is commented there, by the connection's account.
describe('delegating an issue of another tracker', () => {
  const assign = { id: 'assign' } as never;
  const said = (typed: string) => saidText(assign, { me: 'ana-dev', tracker: 'Jira', pr: 'pull request', repo: 'acme/tienda', typed });

  it('says that the context goes out as a comment, only when there is one', () => {
    // Act
    const [without, withContext] = ['', 'Solo el carrito'].map(said);

    // Assert
    expect(without).toBe('Lo delegas como ana-dev: Jira lo muestra delegado, sin comentario');
    expect(withContext).toBe('Lo delegas como ana-dev: Jira lo muestra delegado, con el contexto como comentario, a pedido tuyo');
  });
});

// Going on with a blocked work isn't closing it (#1649): each says its own.
describe('a blocked work of another tracker', () => {
  const who = { me: 'ana-dev', tracker: 'Jira', pr: 'pull request', repo: 'acme/tienda' };

  it('goes on with what was answered, without a comment', () => {
    // Arrange
    const done = { id: 'unblock', label: 'Ya está, continuar' } as never;

    // Act
    const said = ['', 'Ese dato no se puede conseguir'].map((typed) => saidText(done, { ...who, typed }));

    // Assert
    expect(confirmLabel(done)).toBe('Ya está, continuar');
    expect(said).toEqual([
      'Lo pides como ana-dev: el trabajo sigue, sin escribir nada en Jira',
      'Lo pides como ana-dev: el trabajo sigue con tu respuesta, sin escribir nada en Jira',
    ]);
  });

  it('is closed by another name', () => {
    const close = { id: 'finish-work', label: 'Cerrar como hecho' } as never;

    expect(confirmLabel(close)).toBe('Cerrar como hecho');
    expect(saidText(close, { ...who, typed: '' })).toBe('Como ana-dev, lo cierras como hecho: se deja de trabajar y Jira lo muestra cerrado');
  });
});
