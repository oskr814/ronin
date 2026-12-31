import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// What implement says of an error nobody can see again (#1649): it's tried,
// and a probable cause ends in a pull request that says so.
const implement = readFileSync(new URL('../../plugin/skills/implement/SKILL.md', import.meta.url), 'utf8');

describe('an error, for the skill that fixes it', () => {
  it('is tried before stopping, and not reproducing it is no reason to stop', () => {
    expect(implement).toContain('**Intenta reproducirlo**');
    expect(implement).toContain('Que un error no se reproduzca no alcanza para detenerte');
    expect(implement).not.toContain('un bug que no puedes reproducir');
  });

  it('asks for production data once, and stops only where being wrong is dangerous', () => {
    expect(implement).toContain('**Pide un dato de producción una sola vez,**');
    expect(implement).toContain('si equivocarse es peligroso y no hay forma de comprobarlo antes');
  });
});
