import { describe, expect, it } from 'vitest';
import { phaseOf, type Phased } from './phases.js';

const at = (status: string, over: Partial<Phased> = {}) => {
  const { cur, tone, labels } = phaseOf({ status, turn: false, advance: null, ...over });

  return [labels[Math.min(cur, 3)], cur, tone];
};

describe('the phases of a request', () => {
  it('goes from what is wanted to having it, whoever looks at it', () => {
    expect(at('asking')).toEqual(['Definición', 0, 'idle']);
    expect(at('minor')).toEqual(['Definición', 0, 'run']);
    expect(at('proposed')).toEqual(['Definición', 0, 'idle']);
    expect(at('awaiting-dev')).toEqual(['Decisión', 1, 'idle']);
    expect(at('big')).toEqual(['Decisión', 1, 'idle']);
    expect(at('approved')).toEqual(['Desarrollo', 2, 'run']);
    expect(at('done', { advance: { state: 'merged' } })).toEqual(['Publicado', 3, 'idle']);
    expect(at('done', { advance: { state: 'live' } })).toEqual(['Publicado', 4, 'idle']);
  });

  it('is amber only for whoever has something to do', () => {
    expect(at('asking', { turn: true })).toEqual(['Definición', 0, 'warn']);
    expect(at('awaiting-dev', { turn: true })).toEqual(['Decisión', 1, 'warn']);
  });

  it('a big one is in development once it is done without a spec, has its pull request or the model says so', () => {
    expect(at('big', { direct: { by: 'ana-dev' } })[0]).toBe('Desarrollo');
    expect(at('big', { pr: 12 })[0]).toBe('Desarrollo');
    expect(at('big', { advance: { state: 'working' } })[0]).toBe('Desarrollo');
  });

  it('says how it ended when it is not published', () => {
    expect(at('declined')).toEqual(['No se hará', 1, 'crit']);
    expect(at('cancelled')).toEqual(['Cancelado', 0, 'idle']);
    expect(at('resolved', { advance: { state: 'ended' } })).toEqual(['Resuelto', 4, 'idle']);
    expect(at('done', { advance: { state: 'ended' } })).toEqual(['Listo', 4, 'idle']);
  });
});
