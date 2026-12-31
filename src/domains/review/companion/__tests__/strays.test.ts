import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { commitAsked, dropTurn, startTurn } = await import('../commit.js');

// What the agent's commands change in the workshop (#1561), on a real git:
// its editing tools say nothing of it.
describe('the files a command of the agent changed', () => {
  let dir: string;
  let asked: string[];
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
  const read = (file: string) => readFileSync(join(dir, file), 'utf8');
  const checkout = () => ({ dir, repo: dir, user: null });
  const committed = () => git('show', '--name-only', '--format=', 'HEAD').split('\n').sort();

  // The answer's commit, with an agent that says `replies`, one per question.
  const commit = (turn: Awaited<ReturnType<typeof startTurn>>, ...replies: Array<string | null>) =>
    commitAsked(checkout(), {
      turn,
      subject: 'Texto nuevo',
      body: '',
      branch: 'feature',
      label: 'prueba',
      ask: async (text) => {
        asked.push(text);
        const reply = replies.shift() ?? null;

        return { ok: reply !== null, reply: reply ?? '' };
      },
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'strays-'));
    asked = [];
    git('init', '--quiet', '-b', 'main');
    git('config', 'user.name', 'ronin');
    git('config', 'user.email', 'ronin@example.test');
    write('.gitignore', 'dist/\n');
    write('app.ts', 'antes\n');
    write('[id].tsx', 'antes\n');
    write('routes.gen.ts', 'antes\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'base');
    git('checkout', '--quiet', '--detach');
  });

  it('go in the commit when the agent says they are its change, and are undone when it says they are not', async () => {
    const turn = await startTurn(checkout());
    write('[id].tsx', 'después\n');
    write('nuevo.ts', 'nuevo\n');
    write('routes.gen.ts', 'generado\n');
    write('reporte.txt', 'de una prueba\n');

    const { made, note } = await commit(turn, 'Incluir: [id].tsx\n- `Incluir: nuevo.ts`\nDescartar: routes.gen.ts\nDescartar: `reporte.txt`');

    expect(made?.files.sort()).toEqual(['[id].tsx', 'nuevo.ts']);
    expect(committed()).toEqual(['[id].tsx', 'nuevo.ts']);
    expect(read('routes.gen.ts')).toBe('antes\n');
    expect(existsSync(join(dir, 'reporte.txt'))).toBe(false);
    expect(git('status', '--porcelain')).toBe('');
    expect(note).toBe('Se deshizo lo que un comando cambió en `routes.gen.ts`, que no era parte del cambio.');
  });

  it('are answered all at once when one command changed many, but for the ones it names', async () => {
    const turn = await startTurn(checkout());
    for (let i = 0; i < 60; i++) write(`pantalla-${i}.ts`, 'después\n');
    write('app.ts', 'después\n');
    write('routes.gen.ts', 'generado\n');

    const { note } = await commit(turn, 'Incluir: todos\nDescartar: routes.gen.ts');

    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('… y 10 más');
    expect(committed()).toHaveLength(61);
    expect(read('routes.gen.ts')).toBe('antes\n');
    expect(git('status', '--porcelain')).toBe('');
    expect(note).toBe('Se deshizo lo que un comando cambió en `routes.gen.ts`, que no era parte del cambio.');
  });

  it('without an answer, go in the commit if they were in the repository, stay out if they are new, and the person is told', async () => {
    const turn = await startTurn(checkout());
    write('app.ts', 'después\n');
    write('nuevo.ts', 'nuevo\n');

    const { note } = await commit(turn, null);

    expect(committed()).toEqual(['app.ts']);
    expect(read('nuevo.ts')).toBe('nuevo\n');
    expect(note).toContain('El commit incluye lo que un comando cambió en `app.ts`');
    expect(note).toContain('Quedó fuera del commit lo que un comando creó: `nuevo.ts`');
  });

  it('go with what its tools wrote, a deleted one too', async () => {
    const turn = await startTurn(checkout());
    write('app.ts', 'con su herramienta\n');
    turn.edited.add('app.ts');
    git('rm', '--quiet', 'routes.gen.ts');

    await commit(turn, 'Incluir: routes.gen.ts');

    expect(asked[0]).not.toContain('app.ts');
    expect(committed()).toEqual(['app.ts', 'routes.gen.ts']);
    expect(git('status', '--porcelain')).toBe('');
  });

  it("go in one commit of ronin's when the agent made its own, on another branch too", async () => {
    const base = git('rev-parse', 'HEAD');
    const turn = await startTurn(checkout());
    write('app.ts', 'después\n');
    git('commit', '--quiet', '-am', 'mío');
    git('checkout', '--quiet', '-b', 'otra');
    write('nuevo.ts', 'nuevo\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'mío también');

    const { made } = await commit(turn, 'Incluir: todos');

    expect(made?.files.sort()).toEqual(['app.ts', 'nuevo.ts']);
    expect(git('rev-parse', 'HEAD^')).toBe(base);
    expect(git('log', '-1', '--format=%s')).toBe('Texto nuevo');
    expect(git('status', '--porcelain')).toBe('');
    expect(() => git('symbolic-ref', '--quiet', 'HEAD')).toThrow();
  });

  it('stay out when it staged them and says they are not its change', async () => {
    const turn = await startTurn(checkout());
    write('app.ts', 'después\n');
    write('reporte.txt', 'de una prueba\n');
    git('add', '-A');

    await commit(turn, 'Incluir: app.ts\nDescartar: reporte.txt');

    expect(committed()).toEqual(['app.ts']);
    expect(existsSync(join(dir, 'reporte.txt'))).toBe(false);
  });

  it('are undone with the commit the agent made, when the turn is dropped', async () => {
    const base = git('rev-parse', 'HEAD');
    const turn = await startTurn(checkout());
    write('app.ts', 'después\n');
    git('commit', '--quiet', '-am', 'mío');

    await dropTurn(checkout(), turn);

    expect(git('rev-parse', 'HEAD')).toBe(base);
    expect(read('app.ts')).toBe('antes\n');
  });

  it("aren't the ones changed before the turn, which stay as they were", async () => {
    write('routes.gen.ts', 'de la aplicación\n');
    write('suelto.txt', 'de antes\n');
    const turn = await startTurn(checkout());

    const { made, note } = await commit(turn);

    expect({ made, note, asked }).toEqual({ made: null, note: null, asked: [] });
    expect(read('routes.gen.ts')).toBe('de la aplicación\n');
    expect(read('suelto.txt')).toBe('de antes\n');
  });

  it('are thrown away with the rest when the answer is stopped, back to before the turn', async () => {
    write('routes.gen.ts', 'de la aplicación\n');
    const turn = await startTurn(checkout());
    write('app.ts', 'con su herramienta\n');
    turn.edited.add('app.ts');
    write('routes.gen.ts', 'con un comando\n');
    rmSync(join(dir, '[id].tsx'));

    await dropTurn(checkout(), turn);

    expect(read('app.ts')).toBe('antes\n');
    expect(read('[id].tsx')).toBe('antes\n');
    expect(read('routes.gen.ts')).toBe('de la aplicación\n');
  });
});
