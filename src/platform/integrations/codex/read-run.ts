import { readFile } from 'node:fs/promises';
import type { AgentStats, AgentSubagents } from '../contract/agent.js';
import { LiveCodex, type LiveCodexOptions } from './live.js';
import type { CodexOutcome } from './process.js';

// A run of Codex that only reads (AgentTask.tools 'read'): one turn of a
// conversation's agent, not a `codex exec`. exec without a sandbox runs any
// command, and codex's own sandbox needs namespaces a container may not give
// it; in a conversation codex asks before each command, and ronin takes only
// the ones that read (commands.ts).

export interface CodexReadRun {
  live: Omit<LiveCodexOptions, 'access' | 'commands' | 'onLoginLost' | 'onLimit' | 'onUsage'>;
  prompt: string;
  subagentsFile?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onStep: (line: string) => void;
  onStats: (stats: AgentStats) => void;
}

// Its subagents would have a permission of their own to ask for: it does
// each one's work itself, one after another.
async function withSubagents(prompt: string, file?: string): Promise<string> {
  if (!file) return prompt;

  const subagents = Object.entries(JSON.parse(await readFile(file, 'utf8')) as AgentSubagents);
  if (!subagents.length) return prompt;

  return [
    prompt,
    // tone: keep, part of the agent's prompt.
    'En esta corrida no puedes lanzar subagentes. Haz tú mismo el trabajo de cada uno, uno después de otro, con sus instrucciones:',
    ...subagents.map(([name, { prompt: own }]) => `## ${name}\n\n${own}`),
  ].join('\n\n');
}

export async function runCodexReading(run: CodexReadRun): Promise<CodexOutcome> {
  let limit: { resetAt?: string } | null = null;
  let login = false;
  let late = false;
  const live = new LiveCodex({
    ...run.live,
    access: 'read',
    web: false,
    onLoginLost: () => void (login = true),
    onLimit: (resetAt) => void (limit = resetAt ? { resetAt } : {}),
    onUsage: run.onStats,
  });
  // Stopped rather than interrupted: a turn that doesn't heed it would go on.
  const stop = () => void live.stop(0).catch(() => {});
  const timer = setTimeout(() => {
    late = true;
    stop();
  }, run.timeoutMs);
  run.signal?.addEventListener('abort', stop, { once: true });

  try {
    const prompt = await withSubagents(run.prompt, run.subagentsFile);
    await live.start();
    if (live.sessionId) run.onStats({ sessionId: live.sessionId });
    if (run.signal?.aborted || late) return ended(false, 'la corrida se detuvo antes de empezar');

    const { ok, reply } = await live.ask(prompt, run.onStep);

    return ended(ok, reply);
  } finally {
    clearTimeout(timer);
    run.signal?.removeEventListener('abort', stop);
    await live.stop();
  }

  function ended(ok: boolean, reply: string): CodexOutcome {
    if (late) return { kind: 'timed_out', output: '', message: `codex pasó su tiempo (${Math.round(run.timeoutMs / 60_000)} min)` };
    if (ok) return { kind: 'succeeded', output: reply };
    if (limit) return { kind: 'limit', output: '', message: reply, ...limit };

    return { kind: login ? 'login' : 'failed', output: '', message: reply || 'codex terminó sin responder' };
  }
}
