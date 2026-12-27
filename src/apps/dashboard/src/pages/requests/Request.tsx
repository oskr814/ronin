import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { duration } from '@apps/dashboard/src/lib/runs.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { ago, useNow } from '@ui/time.js';
import { ActionsContext, type Actions, type Section } from './components/Request/actions.js';
import { Activity } from './components/Request/Activity.js';
import { Chat } from './components/Request/Chat.js';
import { Data } from './components/Request/Data.js';
import { GitHub } from './components/Request/GitHub.js';
import { Crumb, State } from './components/Request/Head.js';
import { Lightbox } from './components/Request/Lightbox.js';
import { Now } from './components/Request/Now.js';
import { Priority } from './components/Request/Priority.js';
import { Repro } from './components/Request/Repro.js';
import { Runs } from './components/Request/Runs.js';
import { Technical } from './components/Request/Technical.js';
import { foldId, Folds, type FoldOf } from './components/page/Folds.js';
import { PrototypeRow, RequestPage } from './components/page/RequestPage.js';
import { EVERY_MS, firstName, type Detail } from './model.js';
import { phaseOf } from './phases.js';

// A portal request's page (#132) for the team: what was asked and what to do
// now, with everything else folded under it (#1467): its conversation, what's
// behind it, its issue and PR, what happened, and its runs.

// What's open on it, kept while the person is elsewhere and dropped for
// another request. Null: what it opens with.
interface View {
  n: number;
  open: Section[] | null;
  show: 'issue' | 'pr';
  run: string | null;
}

// The last thing made to decide on: a reproduction or a prototype.
const madeOf = (d: Detail) => d.bug?.reproductions.at(-1) ?? (d.worded ? undefined : d.prototypes.at(-1));

// Folded, unless there's something to read first: what the person answered
// the team, or an older proposal, whose points to decide are in its summary.
function opensWith(d: Detail): Section[] {
  if (d.messages.at(-1)?.to === 'team') return ['chat'];

  const made = madeOf(d);

  return d.status === 'awaiting-dev' && made && !made.team ? ['tech'] : [];
}

export function Request({ n, run }: { n: number; run?: string | null }) {
  const shell = useShell();
  const words = useWords();
  const now = useNow();
  const fresh: View = { n, open: null, show: 'issue', run: null };
  const [kept, setView] = useViewState<View>('request', fresh);
  const view = kept.n === n ? kept : fresh;
  const set = (change: Partial<View>) => setView({ ...view, ...change });
  const [zoom, setZoom] = useState<string | null>(null);
  // What was just asked for from elsewhere in the page: it goes into view once drawn.
  const [goTo, setGoTo] = useState<Section | null>(null);
  const body = useRef<HTMLDivElement>(null);
  // A run asked for from elsewhere (Hoy's timeline), on Corridas.
  useEffect(() => {
    if (!run) return;
    setView({ ...view, open: ['runs'], run });
    setGoTo('runs');
    // Only when a run is asked for: with `view`, folding it would open it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run]);

  const query = useQuery({
    queryKey: ['request', n],
    queryFn: () => ok(client.api.requests[':n'].$get({ param: { n: String(n) } })),
    refetchInterval: EVERY_MS,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);

  const d = query.data;
  const here = Boolean(d);
  useEffect(() => {
    if (!goTo || !here) return;
    body.current?.querySelector(`#${foldId(goTo)}`)?.scrollIntoView?.({ block: 'start' });
    setGoTo(null);
  }, [goTo, here]);

  if (!d) {
    const error = query.error && !(query.error instanceof ApiError && query.error.status === 401) ? query.error.message : null;
    return <div className="today pd">{error ? <p className="bad">{error}</p> : <div className="empty">Cargando…</div>}</div>;
  }

  const w = words(d.repo);
  const open = view.open ?? opensWith(d);
  const opened = (section: Section) => (open.includes(section) ? open : [...open, section]);
  const actions: Actions = {
    show: (section) => {
      set({ open: opened(section) });
      setGoTo(section);
    },
    run: (runId) => {
      set({ open: opened('runs'), run: runId });
      setGoTo('runs');
    },
    zoom: setZoom,
  };
  const page = d.worded ? undefined : d.prototypes.filter((p) => p.html).at(-1);
  const made = madeOf(d);
  const tries = d.bug?.reproductions.length ?? 0;
  const took = duration(d.runs.reduce((total, r) => total + (r.durationMs ?? 0), 0));

  // Reproducción, only for a reported error; Issue, once it has one (GitHub's
  // or another tracker's, #501), and its PR with it.
  const folds: Array<FoldOf<Section> | false> = [
    {
      id: 'chat',
      title: `Conversación con ${firstName(d.person)}`,
      sub: d.messages.length === 1 ? '1 mensaje' : `${d.messages.length} mensajes`,
      body: () => <Chat d={d} />,
    },
    Boolean(d.bug) && {
      id: 'repro',
      title: 'Reproducción',
      sub: tries === 0 ? 'sin intentos' : tries === 1 ? '1 intento' : `${tries} intentos`,
      body: () => <Repro d={d} />,
    },
    Boolean(d.verdict) && {
      id: 'tech',
      title: 'Detalle técnico',
      sub: d.scope || made?.team ? 'los cambios, las pruebas y los riesgos' : 'lo que se leyó del código',
      body: () => <Technical d={d} />,
    },
    Boolean(d.issue || d.workItem) && {
      id: 'gh',
      title: d.pr ? `${capital(w.issue.one)} y ${w.change.one}` : 'Issue',
      sub: [d.issue ? `#${d.issue.number}` : d.work?.key, d.pr ? w.change.ref(d.pr) : null].filter(Boolean).join(' · '),
      body: () => <GitHub d={d} show={view.show} setShow={(show) => set({ show })} />,
    },
    { id: 'his', title: 'Historial', sub: `último movimiento ${ago(d.lastAt, now)}`, body: () => <Activity d={d} /> },
    {
      id: 'runs',
      title: 'Corridas',
      sub: d.runs.length ? `${d.runs.length} · ${took}` : 'ninguna en los últimos 14 días',
      body: () => <Runs d={d} open={view.run} close={() => set({ run: null })} />,
    },
    { id: 'data', title: 'Datos del pedido', sub: d.appName, body: () => <Data d={d} /> },
  ];

  return (
    <ActionsContext.Provider value={actions}>
      <RequestPage
        number={d.number}
        title={d.title}
        crumb={<Crumb d={d} />}
        state={<State d={d} />}
        steps={phaseOf(d)}
        asked={d.messages[0]?.text ?? ''}
        prototype={
          page && (
            <PrototypeRow
              version={page.version ?? page.round}
              sub={d.decision?.kind === 'approved' ? `${firstName(d.person)} lo aprobó ${ago(d.decision.at, now)}` : null}
              href={`/api/requests/${d.number}/prototypes/${page.round}/page`}
            />
          )
        }
        body={body}
      >
        <Priority d={d} />
        <Now d={d} />
        <Folds
          folds={folds.filter((f) => f !== false)}
          open={open}
          toggle={(id) => set({ open: open.includes(id) ? open.filter((x) => x !== id) : [...open, id] })}
        />
      </RequestPage>
      {zoom && <Lightbox n={d.number} file={zoom} close={() => setZoom(null)} />}
    </ActionsContext.Provider>
  );
}
