import { describe, expect, it } from 'vitest';
import { eventsSchema } from './protocol.js';

const said = (action: object) => eventsSchema.safeParse({ events: [{ type: 'action', action }] });

describe('what a machine says it did itself', () => {
  it('is taken with its texts cut, and nothing else it brings', () => {
    const parsed = said({
      name: 'services.run',
      outcome: 'error',
      error: 'e'.repeat(9_000),
      about: 'a'.repeat(9_000),
      url: 'https://pedidos.example.com',
      reads: true,
    });

    expect(parsed.data?.events).toEqual([
      { type: 'action', action: { name: 'services.run', outcome: 'error', error: 'e'.repeat(2_000), about: 'a'.repeat(160) } },
    ]);
  });

  it('is refused when it is not one of its own, or ended in no known way', () => {
    const asked = said({ name: 'git.push', outcome: 'ok' });
    const unknown = said({ name: 'services.up', outcome: 'quizás' });

    expect([asked.success, unknown.success]).toEqual([false, false]);
  });
});
