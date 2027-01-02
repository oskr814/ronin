import { openBrief } from '@apps/dashboard/src/lib/brief.js';
import { Dot, duration } from '@apps/dashboard/src/lib/runs.js';
import { runLook, runText, type TaskPageView } from '@apps/dashboard/src/lib/tasks.js';
import { ago, useNow } from '@ui/time.js';

// Each time it ran, the last first; a click opens the conversation where it's answered.
export function Runs({ task }: { task: TaskPageView }) {
  const now = useNow();
  const { conversation, runs } = task;
  if (!runs.length) return <p className="fw-none">Todavía no corrió.</p>;

  return runs.map((run) => {
    const { dot, label } = runLook(run);

    return (
      <button key={run.id} type="button" className="tk-run" disabled={!conversation} onClick={() => conversation && openBrief(conversation)}>
        <Dot cls={dot} />
        <span className="t">{runText(run)}</span>
        <span className="w">{ago(run.at, now)}</span>
        {run.summary && (
          <small>
            {label}
            {run.took !== null && ` · ${duration(run.took)}`}
          </small>
        )}
      </button>
    );
  });
}
