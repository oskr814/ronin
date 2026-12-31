import { describe, expect, it } from 'vitest';
import { traceOf } from './trace.js';

const call = (name: string, outcome: 'ok' | 'refused' = 'ok', error?: string) => ({ at: '2026-12-30T10:00:00Z', name, outcome, ...(error ? { error } : {}) });

describe('what is noted of an action', () => {
  it('says what it was about and where it is, never the text it wrote', () => {
    const trace = traceOf(
      call('issue.create'),
      { title: 'Cupones vencidos', body: 'El detalle' },
      { url: 'https://github.com/northwind/shoppingcart/issues/42' },
    );

    expect(trace).toEqual({
      name: 'issue.create',
      outcome: 'ok',
      about: 'Cupones vencidos',
      url: 'https://github.com/northwind/shoppingcart/issues/42',
    });
    expect(traceOf(call('pr.comment'), { body: 'Un texto' })).toEqual({ name: 'pr.comment', outcome: 'ok' });
  });

  it('tells what only read apart, and keeps why one was refused', () => {
    expect(traceOf(call('issue.read'), { number: 7 })).toMatchObject({ reads: true, about: '#7' });
    expect(traceOf(call('git.push', 'refused', 'no hay nada que subir'), {})).toEqual({
      name: 'git.push',
      outcome: 'refused',
      error: 'no hay nada que subir',
    });
  });

  it('names the service and its command on one short line, and no link that is not one', () => {
    const trace = traceOf(call('app.exec'), { service: 'db', command: `psql\n${'x'.repeat(300)}` }, { url: 'javascript:alert(1)' });

    expect(trace.about).toMatch(/^db: psql x+…$/);
    expect(trace.about).toHaveLength(160);
    expect(trace).not.toHaveProperty('url');
  });
});
