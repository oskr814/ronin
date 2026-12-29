import { Glyph } from '@ui/components/Glyph.js';
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { keepView, keptLayout, keptView, showLayout, toParent, type Layout, type Pick } from '../frame.js';
import { readChat, type LiveChatView } from './api.js';
import { LiveBox } from './LiveBox.js';
import { LiveThread } from './LiveThread.js';
import { Panel, Pill, useFrame } from './Panel.js';

// The chat of a live preview (#752, #1084), in an iframe over the preview:
// the conversation of its issue and PR, the same one the dashboard's column
// shows, with the issue's spec in its place, drawn with the conversation's
// components (ui/components/conversation). It reads it every 2 s; ronin's
// answer shows its steps while it works, and its text as far as the answer
// kept it (every 2 s, #1121).

const READ_MS = 2_000;
const LAYOUT = 'ronin-live-layout:/__ronin/api';
const VIEW = 'ronin-live-view:/__ronin/api';

// How much of the preview's data is in, as the conversation tells it.
const dataIn = (view: LiveChatView) => view.messages.flatMap((m) => m.data ?? []).reduce((n, d) => n + (d.done ?? (d.state === 'done' ? 1 : 0)), 0);

export function LiveChat() {
  const [view, setView] = useState<LiveChatView | null>(() => keptView(VIEW));
  // The conversation read at least once since the page opened.
  const [read, setRead] = useState(false);
  // The data the page has: what was in at that first reading.
  const [atOpen, setAtOpen] = useState<number | null>(null);
  const [lost, setLost] = useState(false);
  const [layout, setLayout] = useState<Layout>(() => keptLayout(LAYOUT) ?? { open: false, left: false });
  const [page, setPage] = useState('');
  const [picked, setPicked] = useState<Pick | null>(null);
  const [picking, setPicking] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const now = await readChat();
      setView(now);
      setRead(true);
      if (now) setAtOpen((was) => was ?? dataIn(now));
      keepView(VIEW, now);
      setLost(false);
    } catch {
      setLost(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), READ_MS);

    return () => clearInterval(timer);
  }, [refresh]);
  useLayoutEffect(() => showLayout(LAYOUT, layout), [layout]);

  const writes = Boolean(view?.canWrite);
  const togglePick = () => {
    toParent({ type: picking ? 'pick-stop' : 'pick-start' });
    setPicking(!picking);
  };
  const open = () => setLayout((l) => ({ ...l, open: true }));
  useFrame({ writes, picking, togglePick, setPage, setPicking, setPicked, open });

  const fresh = view !== null && atOpen !== null && dataIn(view) > atOpen;
  const loading = Boolean(view?.messages.some((m) => m.status === 'working' && m.data));
  // What the pill says without opening it: the data on its way, and that it's in.
  const says = loading ? 'Cargando los datos' : fresh ? 'Hay datos nuevos' : null;
  useLayoutEffect(() => toParent({ type: 'wide', wide: says !== null, stays: loading }), [says, loading]);

  // Open and not read yet: the panel in its place, without the conversation.
  if (layout.open && !view && !read) return <Panel title="Chat" sub="" onLayout={setLayout} />;

  if (!layout.open || !view) {
    const working = (view?.session.working ?? null) !== null;
    const unsent = view?.live.unsent.count ?? 0;
    const say = working ? 'Respondiendo…' : unsent ? `${unsent} sin enviar` : 'Chat';

    return <Pill say={say} working={working} count={unsent} says={says} onOpen={open} />;
  }

  const { live } = view;
  const sub = [`#${live.item.split('#').at(-1)}`, view.branch, !view.canWrite && 'solo lectura'].filter(Boolean).join(' · ');

  return (
    <Panel
      title={view.title ?? 'Chat'}
      sub={sub}
      onLayout={setLayout}
      link={
        live.dashboard && (
          <a className="ib" href={live.dashboard} target="_blank" rel="noopener" title="Abrir en el tablero" aria-label="Abrir en el tablero">
            <Glyph name="out" />
          </a>
        )
      }
    >
      <LiveThread
        talk={view}
        blocked={view.blocked}
        me={live.me}
        cards={live.cards}
        dashboard={live.dashboard}
        lost={lost}
        onChanged={() => void refresh()}
        hello={
          live.edits
            ? 'Pide un cambio y lo ves aquí en unos segundos. La conversación es la del tablero: lo que se escribe en uno se ve en el otro.'
            : 'Todavía nadie escribió en esta conversación.'
        }
        writes={view.canWrite}
      />
      <LiveBox
        view={view}
        page={page}
        picked={picked}
        picking={picking}
        fresh={fresh}
        onPick={togglePick}
        onUnpick={() => setPicked(null)}
        onRepick={setPicked}
        onChanged={() => void refresh()}
      />
    </Panel>
  );
}
