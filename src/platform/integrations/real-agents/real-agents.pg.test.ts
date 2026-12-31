import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openGate } from '@platform/agents/egress/gate.js';
import { programPath } from '@platform/agents/program/pins.js';
import { config } from '@platform/config/config.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { AgentIntegration, AgentStats, AgentStep, AgentTask, LiveAgent } from '../contract/agent.js';
import { ClaudeAgent } from '../claude/agent.js';
import { CodexAgent } from '../codex/agent.js';
import { expectIntegrationError } from '../contract-tests/common.js';
import { setConnectionCredential } from '../registry/credentials.js';
import { startModelApi, type ModelApi } from './model-api.js';

// The programs of agents.json, the real ones (#1490), with ronin's own code
// around them: the other tests use simulators, which say what an earlier
// version said. They go through a gateway, so there's no account and no
// quota: the gateway is a server made up here (model-api.ts).
//
// Only with REAL_AGENTS_DIR, where scripts/real-agents.sh installed them.
// What it doesn't cover: a subscription's login, its limits, and how well the agent works.

const ROOT = process.env.REAL_AGENTS_DIR;
const KEY = 'clave-de-las-conexiones';
const PLUGIN = join(import.meta.dirname, '../../../../plugin');
const mutable = config as unknown as { connectionsKey: string };
// Nothing goes out from the test but its calls to the server.
const QUIET = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };

const AGENTS = [
  { kind: 'claude', model: 'claude-sonnet-4-5', make: (o: Made): AgentIntegration => new ClaudeAgent(o) },
  { kind: 'codex', model: 'gpt-5', make: (o: Made): AgentIntegration => new CodexAgent(o) },
];
type Made = { connectionId: string; account: string; command: string; baseEnv: NodeJS.ProcessEnv };

const temp = (name: string) => mkdtempSync(join(tmpdir(), `ronin-real-${name}-`));

describe.skipIf(!ROOT).each(AGENTS)('the real $kind', ({ kind, model, make }) => {
  const db = useTestDb(['events', 'quotas', 'agent_levels', 'connections']);
  const savedKey = mutable.connectionsKey;
  let api: ModelApi;
  let agent: AgentIntegration;
  let worktree: string;
  let live: LiveAgent | null = null;

  beforeEach(async () => {
    mutable.connectionsKey = KEY;
    process.env.RONIN_LOGS_DIR = temp('logs');
    api = await startModelApi();
    worktree = temp('worktree');
    const { id } = await db()
      .insertInto('connections')
      .values({
        integration: kind,
        name: 'gateway',
        roles: ['agent'],
        credential_kind: 'gateway',
        config: JSON.stringify({ account: 'gateway-1', baseUrl: api.url }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await setConnectionCredential(db(), id, 'sk-prueba', KEY, 'test');
    agent = make({
      connectionId: id,
      account: 'gateway-1',
      command: programPath(kind, ROOT!),
      // IS_SANDBOX, as ronin's image: without it claude doesn't run as root.
      baseEnv: { PATH: process.env.PATH, HOME: temp('home'), IS_SANDBOX: '1' },
    });
  });
  afterEach(async () => {
    await live?.stop();
    live = null;
    await api.close();
    mutable.connectionsKey = savedKey;
  });

  const run = async (prompt: string, task: Partial<AgentTask> = {}, env: Record<string, string> = {}) => {
    const steps: AgentStep[] = [];
    const stats: AgentStats = {};
    const result = await agent.run(
      {
        runId: 'prueba',
        prompt,
        model,
        maxDurationMs: 60_000,
        onStep: (s) => steps.push(s),
        onStats: (s) => Object.assign(stats, s),
        ...task,
      },
      { path: worktree, env: { ...QUIET, ...env } },
    );

    return { result, steps, stats };
  };

  it('runs a task: its tool, its answer, its steps and its totals', async () => {
    // Arrange
    writeFileSync(join(worktree, 'nota.txt'), 'dato-archivo\n');

    // Act
    const { result, steps, stats } = await run('Corre: cat nota.txt && echo hecho > salida.txt');

    // Assert
    expect(result).toMatchObject({ status: 'succeeded', output: 'Vi: dato-archivo' });
    expect(existsSync(join(worktree, 'salida.txt'))).toBe(true);
    expect(steps.map((s) => s.kind)).toEqual(['tool', 'text']);
    expect(steps[0]).toMatchObject({ name: 'Bash', summary: expect.stringContaining('cat nota.txt') });
    expect(stats).toMatchObject({ sessionId: expect.any(String), outputTokens: 20 });
    expect(new Set(api.asked.map((a) => a.auth))).toEqual(new Set(['Bearer sk-prueba']));
    expect(api.asked[0]!.body.model).toBe(model);
  });

  // What sends its way out through ronin (agents/egress/): both programs have to heed it.
  it('calls its model through the proxy its environment names', async () => {
    // Arrange: a proxy that knows where a site that doesn't exist is.
    const sites: string[] = [];
    const proxy = createServer((req, res) => {
      const url = new URL(req.url!);
      sites.push(url.hostname);
      const { hostname: host, port } = new URL(api.url);
      const out = request({ host, port, path: `${url.pathname}${url.search}`, method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      });
      req.pipe(out);
    });
    await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
    const gate = await openGate(() => {});
    const own = gate.env.HTTP_PROXY!;
    const mine = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const env = Object.fromEntries(Object.entries(gate.env).map(([name, value]) => [name, value === own ? mine : value]));
    await db()
      .updateTable('connections')
      .set({ config: JSON.stringify({ account: 'gateway-1', baseUrl: 'http://modelos.invalid' }) })
      .execute();

    // Act
    const { result } = await run('Hola dato-lejano', {}, env);
    proxy.closeAllConnections();
    proxy.close();
    await gate.close();

    // Assert
    expect(result).toMatchObject({ status: 'succeeded', output: 'Vi: dato-lejano' });
    expect(new Set(sites)).toEqual(new Set(['modelos.invalid']));
  });

  it("has what it runs turned down on a site that isn't allowed", async () => {
    // Arrange
    const gate = await openGate(() => {}, { allows: () => false, named: () => false });

    // Act
    const { result } = await run("Corre: curl -s -o /dev/null -w '%{http_code}' http://otro.invalid/ > codigo.txt", {}, gate.env);
    await gate.close();

    // Assert
    expect(result.status).toBe('succeeded');
    expect(readFileSync(join(worktree, 'codigo.txt'), 'utf8')).toBe('403');
  });

  it('goes on with a session, and on a copy of it', async () => {
    // Arrange
    const dir = temp('session');
    const first = await run('Guarda dato-primero', { session: { dir } });
    const id = first.stats.sessionId!;

    // Act
    const kept = await agent.sessionKept(id, dir);
    const fork = await run('Sigue con dato-copia', { session: { dir, resume: id, fork: true } });
    const resumed = await run('Sigue con dato-segundo', { session: { dir, resume: id } });

    // Assert
    expect(kept).toBe(true);
    expect(fork.result.output).toBe('Vi: dato-primero, dato-copia');
    expect(fork.stats.sessionId).not.toBe(id);
    expect(resumed.result.output).toBe('Vi: dato-primero, dato-segundo');
    expect(resumed.stats.sessionId).toBe(id);
  });

  // The chat reads a copy of the branch's code and changes the workshop's, on one session.
  it('goes on with a session from another folder, and back', async () => {
    // Arrange
    const configDir = temp('chat');
    const talk = async (cwd: string, text: string, resume?: string) => {
      const env = { ...QUIET, HOME: temp('home'), PATH: process.env.PATH! };
      live = agent.live({
        cwd,
        user: null,
        model,
        pluginDir: PLUGIN,
        label: 'chat de prueba',
        access: 'read',
        commands: 'any',
        configDir,
        env,
        ...(resume ? { resume } : {}),
      });
      await live.start();
      const said = await live.ask(text, () => {});
      const id = live.sessionId!;
      await live.stop();

      return { said, id };
    };
    const [copy, workshop] = [temp('copia'), temp('taller')];

    // Act
    const first = await talk(copy, 'Guarda dato-primero');
    const second = await talk(workshop, 'Sigue con dato-segundo', first.id);
    const third = await talk(copy, 'Sigue con dato-tercero', second.id);

    // Assert
    expect(second.said).toMatchObject({ ok: true, reply: 'Vi: dato-primero, dato-segundo' });
    expect(third.said).toMatchObject({ ok: true, reply: 'Vi: dato-primero, dato-segundo, dato-tercero' });
  });

  it("gets ronin's skills and the task's subagents", async () => {
    // Arrange
    const subagentsFile = join(temp('subagents'), 'agents.json');
    writeFileSync(subagentsFile, JSON.stringify({ 'revisor-de-prueba': { description: 'Revisa', prompt: 'Revisa el cambio.', tools: ['Read'] } }));

    // Act
    const { result } = await run('Hola', { pluginDir: PLUGIN, subagentsFile, needs: { plugins: true, subagents: true } });

    // Assert
    const sent = JSON.stringify(api.asked.map((a) => a.body));
    expect(result.status).toBe('succeeded');
    expect(sent).toContain('ronin:implement');
    expect(sent).toContain('revisor-de-prueba');
  });

  // A fork's review: the model asks for a command, and it isn't run.
  it('only reads when the task says so', async () => {
    // Act
    const { result } = await run('Corre: touch prohibido.txt', { tools: 'read', pluginDir: PLUGIN });

    // Assert
    expect(existsSync(join(worktree, 'prohibido.txt'))).toBe(false);
    expect(result.output).not.toContain('dato-');
    if (kind === 'claude') {
      const offered = (api.asked[0]!.body.tools as Array<{ name: string }>).map((t) => t.name);
      expect(offered).toContain('Read');
      expect(offered.filter((name) => ['Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch'].includes(name))).toEqual([]);
    }
  });

  it('answers a plain call without changing anything', async () => {
    // Act
    const { result } = await run('Resume dato-llano', { tools: 'none' });

    // Assert
    expect(result).toMatchObject({ status: 'succeeded', output: 'Vi: dato-llano' });
  });

  it('says a gateway without budget is out of quota', async () => {
    // Arrange
    api.spent = true;

    // Act
    const error = await expectIntegrationError(run('Hola'), 'quota_exhausted');

    // Assert
    expect(error.resetAt).toBeInstanceOf(Date);
    expect((await agent.quota())?.exhausted).toBe(true);
  });

  // The chat: what it may do is decided by ronin, through the agent's permissions.
  it('talks: a turn after another, its text as it comes, only the commands it may run', async () => {
    // Arrange
    const bin = temp('bin');
    // codex runs each command in a login shell, whose profile may set PATH again.
    const home = temp('home');
    writeFileSync(join(home, '.profile'), `PATH=${bin}:$PATH\n`);
    writeFileSync(join(bin, 'ronin-act'), '#!/bin/sh\necho dato-accion\n', { mode: 0o755 });
    live = agent.live({
      cwd: worktree,
      user: null,
      model,
      pluginDir: PLUGIN,
      label: 'chat de prueba',
      access: 'edit',
      partialText: true,
      commands: ['ronin-act'],
      configDir: temp('chat'),
      env: { ...QUIET, HOME: home, PATH: `${bin}:${process.env.PATH}` },
    });
    await live.start();
    const steps: string[] = [];
    const texts: string[] = [];
    const ask = (text: string) => live!.ask(text, (s) => steps.push(s), undefined, { onText: (t) => texts.push(t) });

    // Act
    const first = await ask('Corre: ronin-act ver');
    const second = await ask('Corre: touch prohibido.txt');

    // Assert
    expect(first).toMatchObject({ ok: true, reply: 'Vi: dato-accion' });
    // What the API says of its last call, not the turn's total.
    expect(first.context?.used).toBe(110);
    expect(first.context?.window).toBeGreaterThan(100_000);
    expect(second).toMatchObject({ ok: true, reply: 'Vi: dato-accion' });
    expect(existsSync(join(worktree, 'prohibido.txt'))).toBe(false);
    expect(steps.join('\n')).toContain('ronin-act ver');
    expect(texts).toContain('Vi: dato-accion');
    expect(live.sessionId).toEqual(expect.any(String));
  });
});
