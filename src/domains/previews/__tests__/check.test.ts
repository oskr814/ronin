import { describe, expect, it, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const crashedServices = vi.fn(async (): Promise<object[]> => []);
vi.mock('@domains/runtime/app.js', () => ({ crashedServices, maskVars: (text: string) => text }));
const checkInBrowser = vi.fn();
vi.mock('@domains/runtime/browser-check.js', () => ({ checkInBrowser }));

const { checkPreview, problemsOf } = await import('../preview/check.js');

const clean = { unreachable: [], failed: [], serverErrors: [], pageErrors: [] };
const LOCAL = 'POST http://localhost:5001/api/login';
const session = { dir: '/w' } as never;

describe('problemsOf', () => {
  it('says nothing when all is well', () => {
    expect(problemsOf(clean, [])).toEqual([]);
  });

  it('tells an address nobody else reaches, an error of the app and a lack of memory, one per line', () => {
    const oom = { service: 'api', exitCode: 1, oom: true };

    const lines = problemsOf({ ...clean, unreachable: [LOCAL], serverErrors: ['GET http://x/orders (500)'] }, [oom]);

    expect(lines).toEqual([expect.stringContaining(LOCAL), expect.stringContaining('/orders (500)'), 'El servicio `api` se cayó por falta de memoria.']);
  });
});

describe('checkPreview', () => {
  it('gives what the browser found and the services that went down', async () => {
    checkInBrowser.mockResolvedValueOnce({ ...clean, unreachable: [LOCAL] });
    crashedServices.mockResolvedValueOnce([{ service: 'api', exitCode: 1, oom: false }]);

    const problems = await checkPreview(7, session, 'http://preview.localhost:20000', {});

    expect(problems).toEqual([expect.stringContaining(LOCAL), 'El servicio `api` se cayó (código 1).']);
  });

  it('never holds a preview because the check itself failed', async () => {
    checkInBrowser.mockRejectedValueOnce(new Error('no hay navegador'));

    const problem = await checkPreview(7, session, 'http://preview.localhost:20000', {});

    expect(problem).toBeNull();
  });
});
