import { useQuery } from '@tanstack/react-query';
import { type ItemView, showRun } from '@apps/dashboard/src/shell/hooks.js';
import { DAY_MS, dayMonth, hhmm } from '@apps/dashboard/src/lib/format.js';
import { duration, RUN_STATE, RunDot, Since, Skeleton } from '@apps/dashboard/src/lib/runs.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { type ListedRun, listedRuns } from './model.js';
import { useAllRuns } from './older.js';

const dated = (d: Date) => d.toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '');

// The day a run started: today, yesterday or its date, with its year if it's another.
function dayOf(iso: string): string {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const at = new Date(iso);
  if (at.getFullYear() !== new Date().getFullYear() && Date.now() - at.getTime() > 14 * DAY_MS) return dated(at);

  const days = Math.round((start(new Date()) - start(at)) / DAY_MS);
  return days === 0 ? 'Hoy' : days === 1 ? 'Ayer' : dayMonth(iso);
}

// An item's runs, newest first and by day, all written the same: what it
// was, how it ended if not well, its model and effort, when and how long. Each opens its
// transcript, which has the rest. `tab`: as the item's Corridas tab; without
// it, a view of its own, for what has no such tab (shell/state/reading.ts, showRuns).
export function History({ v, tab = false }: { v: ItemView; tab?: boolean }) {
  const { item } = v;
  const { runs, older } = useAllRuns(v);
  const { data: commands } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const listed = listedRuns(item, runs, commands ?? []);
  const days: Array<[string, ListedRun[]]> = [];
  for (const run of listed) {
    const day = dayOf(run.startedAt);
    if (days.at(-1)?.[0] === day) days.at(-1)![1].push(run);
    else days.push([day, [run]]);
  }

  return (
    <>
      {!tab && item.kind !== 'other' && (
        <div className="runs">
          <button className="pill back-ficha" onClick={() => showRun(item.id, 0, 'ficha')}>
            ← Ficha
          </button>
        </div>
      )}
      <div className="hist">
        {listed.length === 0 &&
          (v.runs === null ? (
            <Skeleton kind="hist" />
          ) : (
            <div className="empty">
              <b>Sin corridas de agentes en los últimos 14 días</b>
            </div>
          ))}
        {days.map(([day, list]) => (
          <section key={day}>
            <h3>{day}</h3>
            <ol>
              {list.map((run) => (
                <li key={run.index}>
                  <Row run={run} open={() => showRun(item.id, run.index, 'tx')} />
                </li>
              ))}
            </ol>
          </section>
        ))}
        {v.runs !== null && <Older older={older} />}
      </div>
    </>
  );
}

// The way to the ones before the last 14 days, a page each time, and what's left of them.
function Older({ older }: { older: ReturnType<typeof useAllRuns>['older'] }) {
  if (older.data && !older.hasNextPage)
    return <p className="hnote">{older.data.pages[0]?.runs.length ? 'Los pasos de una corrida se guardan 14 días.' : 'No hay corridas anteriores.'}</p>;

  return (
    <div className="hmore">
      <button className="btn-s" disabled={older.isFetching} onClick={() => void older.fetchNextPage()}>
        {older.isFetching ? 'Cargando…' : 'Ver las anteriores'}
      </button>
      {older.error && !older.isFetching && <p className="hnote">No se pudieron cargar: {older.error.message}</p>}
    </div>
  );
}

// Still while it runs: the head's chip is the one that spins (#519).
function Row({ run, open }: { run: ListedRun; open: () => void }) {
  const [, tone, label] = RUN_STATE[run.state] ?? RUN_STATE.error!;
  const going = run.state === 'running';

  return (
    <button className="hrow" onClick={open}>
      <RunDot state={run.state} still />
      <b>{run.name}</b>
      {run.state !== 'ok' && <span className={`st ${tone}`}>{going ? 'en curso' : label}</span>}
      {run.model && <span className="by">{run.model}</span>}
      <span className="m">
        {going ? (
          <Since at={run.startedAt} />
        ) : (
          [hhmm(run.startedAt), run.durationMs !== undefined ? duration(run.durationMs) : null].filter(Boolean).join(' · ')
        )}
      </span>
    </button>
  );
}
