import { RunActions } from './RunAction.js';
import { duration, type RunLine } from './runs.js';

// A run's transcript: its steps and how it ended. Apart from the rest of a
// run's pieces (runs.tsx), which every page loads: this comes when one is opened.

const VERB: Record<string, string> = {
  Bash: 'Corrió',
  Read: 'Leyó',
  Edit: 'Editó',
  MultiEdit: 'Editó',
  Write: 'Escribió',
  NotebookEdit: 'Editó',
  Grep: 'Buscó',
  Glob: 'Buscó',
  WebFetch: 'Abrió',
  WebSearch: 'Buscó en la web',
  Task: 'Lanzó un agente',
  Agent: 'Lanzó un agente',
  TodoWrite: 'Anotó tareas',
};

// What's between backticks, as code: what an agent says is short Markdown,
// cut to a line.
const coded = (text: string) => text.split(/`([^`]+)`/).map((piece, i) => (i % 2 ? <code key={i}>{piece}</code> : piece));
// A path inside the checkout from its root, and what was cut (the agents'
// logs say it in English) with «…».
const tidy = (text: string, root?: string) => (root ? text.replaceAll(`${root}/`, '') : text).replace(/… \[truncated\]$/, '…');

function Step({ line, root }: { line: RunLine; root?: string }) {
  const text = tidy(line.text ?? '', root);
  if (line.type === 'text') return <div className="say">{coded(text)}</div>;
  if (line.type === 'tool_error') return <div className="out">{text}</div>;
  if (line.type === 'tool') {
    const summary = tidy(String(line.summary ?? ''), root).replace(/^\$ /, '');
    return (
      <div className="step">
        <b>{VERB[line.name ?? ''] ?? line.name}</b> <span className="arg">{summary}</span>
      </div>
    );
  }
  return null;
}

// The answer some agents end with, which is for ronin to read.
const ANSWER = /^(```(json)?\s*)?\{\s*"/;

const STEPS_GONE = 'Los pasos de esta corrida ya no están: se guardan 14 días.';

// A run's transcript: its steps, or that there are none yet. `root`: the
// checkout it ran in; `ended`: its last words may be its answer.
export function Steps({ lines, root, ended = false }: { lines: RunLine[]; root?: string; ended?: boolean }) {
  const said = lines.filter((line) => ['text', 'tool_error', 'tool'].includes(line.type));
  const last = said.at(-1);
  const gone = lines.some((line) => line.type === 'steps_gone');
  const shown = ended && last?.type === 'text' && ANSWER.test(last.text ?? '') ? said.slice(0, -1) : said;

  return (
    <>
      <RunActions lines={lines} by={lines.find((line) => line.type === 'run_start')?.askedBy} />
      {shown.map((line, i) => (
        <Step key={i} line={line} root={root} />
      ))}
      {!shown.length && <div className="empty">{gone ? STEPS_GONE : ended ? 'El agente no dejó pasos.' : 'El agente todavía no hizo nada.'}</div>}
    </>
  );
}

export function Ending({ summary }: { summary: { state: string; durationMs?: number; error?: string } }) {
  const extra = summary.durationMs !== undefined ? duration(summary.durationMs) : '';
  switch (summary.state) {
    case 'ok':
      return (
        <div className="end ok">
          <b>Terminó bien.</b> {extra}
        </div>
      );
    case 'timeout':
      return (
        <div className="end crit">
          <b>Se pasó del tiempo límite</b> y se cortó. {extra}
        </div>
      );
    case 'usage_limit':
      return (
        <div className="end warn">
          <b>Se quedó sin cuota del agente.</b> Se retoma cuando vuelva la cuota, sin gastar un intento.
        </div>
      );
    case 'cancelled':
      return (
        <div className="end warn">
          <b>Cancelada.</b> {summary.error ?? ''}
        </div>
      );
    case 'cut':
      return (
        <div className="end crit">
          <b>Se cortó:</b> el proceso terminó sin cerrar la corrida.
        </div>
      );
    case 'error':
      return (
        <div className="end crit">
          <b>Falló.</b> {summary.error ?? ''}
        </div>
      );
    default:
      return null;
  }
}

// What the agent did, step by step, and how it ended.
export function Transcript({ run }: { run: { lines: RunLine[]; summary: { state: string; durationMs?: number; error?: string } } }) {
  return (
    <div className="tx pd-tx">
      <Steps lines={run.lines} />
      <Ending summary={run.summary} />
    </div>
  );
}
