import { request } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import * as gate from './gate.js';
import { seenHosts } from './seen.js';
import { withEgress } from './with-egress.js';

const REPO = 'northwind/shoppingcart';

describe('withEgress', () => {
  const db = useTestDb(['egress_hosts', 'connections']);
  const of = { repo: { productRepo: REPO, egressHosts: ['*.permitido.invalid'] }, kind: 'claude', account: 'default', label: 'implement #1' };
  afterEach(() => vi.restoreAllMocks());

  // Goes to each site through the agent's proxy; none of them exists.
  const goTo = (sites: string[]) => async (env: Record<string, string>) => {
    const { hostname: host, port } = new URL(env.HTTPS_PROXY!);
    for (const site of sites)
      await new Promise<void>((done, fail) => {
        const req = request({ host, port, method: 'CONNECT', path: `${site}:443` });
        req.on('connect', (_res, socket) => (socket.destroy(), done()));
        req.on('error', fail);
        req.end();
      });

    return 'listo';
  };

  it("writes down the sites that aren't on the repo's list, and how many went", async () => {
    const answer = await withEgress(of, goTo(['otro.invalid', 'docs.permitido.invalid', 'otro.invalid']));
    await withEgress({ ...of, label: 'review-pr #2' }, goTo(['otro.invalid', 'tercero.invalid']));

    expect(answer).toBe('listo');
    expect((await seenHosts(db())).get(REPO)).toEqual([
      { host: 'otro.invalid', runs: 2, lastLabel: 'review-pr #2', lastAt: expect.any(String) },
      { host: 'tercero.invalid', runs: 1, lastLabel: 'review-pr #2', lastAt: expect.any(String) },
    ]);
  });

  it('turns them down in a repo that blocks, and writes them down too', async () => {
    const status: Record<string, number> = {};
    const blocking = { ...of, repo: { ...of.repo, egressBlock: true } };

    await withEgress(blocking, async (env) => {
      const { hostname: host, port } = new URL(env.HTTPS_PROXY!);
      for (const site of ['otro.invalid', 'docs.permitido.invalid'])
        await new Promise<void>((done, fail) => {
          const req = request({ host, port, method: 'CONNECT', path: `${site}:443` });
          req.on('connect', (res, socket) => ((status[site] = res.statusCode!), socket.destroy(), done()));
          req.on('error', fail);
          req.end();
        });
    });

    expect(status).toEqual({ 'otro.invalid': 403, 'docs.permitido.invalid': 502 });
    expect((await seenHosts(db())).get(REPO)!.map((s) => s.host)).toEqual(['otro.invalid']);
  });

  it('without its way out, starts the agent only where nothing is blocked', async () => {
    vi.spyOn(gate, 'openGate').mockRejectedValue(new Error('sin puertos'));
    const run = vi.fn(async () => 'listo');

    const open = await withEgress(of, run);
    const blocked = withEgress({ ...of, repo: { ...of.repo, egressBlock: true } }, run);

    await expect(blocked).rejects.toThrow('no se pudo abrir la salida');
    expect(open).toBe('listo');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('forgets the ones of more than a month ago', async () => {
    await db().insertInto('egress_hosts').values({ repo: REPO, host: 'viejo.invalid', last_label: 'x' }).execute();
    await db()
      .updateTable('egress_hosts')
      .set({ last_at: new Date(Date.now() - 31 * 86_400_000) as never })
      .execute();
    expect((await seenHosts(db())).size).toBe(0);

    await withEgress(of, goTo(['otro.invalid']));

    expect(await db().selectFrom('egress_hosts').select('host').execute()).toEqual([{ host: 'otro.invalid' }]);
  });

  it('writes nothing outside a repo, and closes when what runs inside fails', async () => {
    let env: Record<string, string> = {};
    await withEgress({ ...of, repo: null }, goTo(['otro.invalid']));
    const failed = withEgress(of, async (given) => {
      env = given;
      throw new Error('se cayó');
    });

    await expect(failed).rejects.toThrow('se cayó');
    await expect(goTo(['otro.invalid'])(env)).rejects.toThrow('ECONNREFUSED');
    expect((await seenHosts(db())).size).toBe(0);
  });
});
