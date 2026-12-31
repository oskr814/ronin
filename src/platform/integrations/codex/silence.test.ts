import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelSilence } from './silence.js';

const MINUTE = 60_000;
const item = (type: string, id = 'i1') => ({ item: { id, type } });

let said: string[];
let silence: ModelSilence;

beforeEach(() => {
  vi.useFakeTimers();
  said = [];
  silence = new ModelSilence('OpenAI', (line) => said.push(line));
});

afterEach(() => {
  silence.end();
  vi.useRealTimers();
});

describe('a turn without a word from the model (#1661)', () => {
  it('says how long it has been, less and less often, and how long it took once it answers', () => {
    // Act
    silence.notice('turn/started', { turn: { id: 't1' } });
    silence.notice('item/started', item('userMessage'));
    vi.advanceTimersByTime(16 * MINUTE);
    silence.notice('item/started', item('reasoning'));

    // Assert
    expect(said).toEqual([...[1, 2, 5, 10, 15].map((n) => `Sin respuesta de OpenAI hace ${n} min`), 'OpenAI respondió después de 16 min']);
  });

  it('says nothing while the model keeps talking, nor once the turn ends', () => {
    // Act
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(50_000);
      silence.notice('item/agentMessage/delta', { itemId: 'm1', delta: 'a' });
    }
    silence.end();
    vi.advanceTimersByTime(10 * MINUTE);

    // Assert
    expect(said).toEqual([]);
  });

  it("doesn't count a command that takes long, and counts again from its end", () => {
    // Act
    silence.notice('item/started', item('commandExecution', 'c1'));
    silence.notice('item/started', item('commandExecution', 'c2'));
    silence.notice('item/completed', item('commandExecution', 'c1'));
    silence.notice('item/commandExecution/outputDelta', { itemId: 'c2', delta: 'ok' });
    vi.advanceTimersByTime(10 * MINUTE);
    const during = [...said];
    silence.notice('item/completed', item('commandExecution', 'c2'));
    vi.advanceTimersByTime(MINUTE);

    // Assert
    expect(during).toEqual([]);
    expect(said).toEqual(['Sin respuesta de OpenAI hace 1 min']);
  });

  it('says which try codex is on, without taking it for an answer', () => {
    // Act
    vi.advanceTimersByTime(10_000);
    silence.notice('error', { willRetry: true, error: { message: 'Reconnecting... 2/5' } });
    vi.advanceTimersByTime(50_000);
    silence.notice('item/started', item('agentMessage'));

    // Assert
    expect(said).toEqual([
      'Se cortó la conexión con OpenAI: Codex reintenta (2 de 5)',
      'Sin respuesta de OpenAI hace 1 min',
      'OpenAI respondió después de 1 min',
    ]);
  });

  it('says the service is full, and keeps saying it while it waits', () => {
    // Act
    silence.notice('error', { willRetry: true, error: { message: 'Reconnecting... 1/5', codexErrorInfo: 'serverOverloaded' } });
    vi.advanceTimersByTime(5 * MINUTE);
    silence.notice('item/started', item('reasoning'));
    vi.advanceTimersByTime(MINUTE);

    // Assert
    expect(said).toEqual([
      'OpenAI está saturado: Codex reintenta (1 de 5)',
      ...[1, 2, 5].map((n) => `OpenAI está saturado: sin respuesta hace ${n} min`),
      'OpenAI respondió después de 5 min',
      'Sin respuesta de OpenAI hace 1 min',
    ]);
  });

  it("tells a cut connection from an error of the service's", () => {
    // Act
    for (const codexErrorInfo of [{ responseStreamDisconnected: { httpStatusCode: null } }, 'internalServerError'])
      silence.notice('error', { willRetry: true, error: { message: 'Reconnecting... 2/5', codexErrorInfo } });

    // Assert
    expect(said).toEqual(['Se cortó la conexión con OpenAI: Codex reintenta (2 de 5)', 'OpenAI devolvió un error: Codex reintenta (2 de 5)']);
  });

  it('names the gateway when there is one', () => {
    // Arrange
    const lines: string[] = [];
    const gateway = new ModelSilence('el gateway', (line) => lines.push(line));

    // Act
    gateway.notice('error', { willRetry: true, error: { message: 'stream disconnected' } });
    gateway.notice('item/started', item('reasoning'));
    gateway.end();

    // Assert
    expect(lines).toEqual(['Se cortó la conexión con el gateway: Codex reintenta', 'El gateway volvió a responder']);
  });
});
