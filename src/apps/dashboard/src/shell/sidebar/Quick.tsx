import type { ReactNode } from 'react';
import { canDo, chooseFilter, goHome, openDeploys, openFollowing, openMetrics, openMeetings, openRequests, openReviews, queryClient, S } from '../state.js';
import { AjNav } from './AjNav.js';
import { QuickList, REQUESTS_ICON, type QuickEntry } from './QuickList.js';

// The sidebar's "en curso", from what Despliegues last read.
const depGoing = () =>
  (queryClient.getQueryData<Array<{ releases?: Array<{ deploy?: { state: string } }> }>>(['deploys']) ?? []).some((r) =>
    (r.releases ?? []).some((x) => x.deploy?.state === 'running'),
  );

const icon = (body: ReactNode) => <svg viewBox="0 0 24 24">{body}</svg>;

export function quickEntries(): QuickEntry[] {
  const snap = S.snap!;
  // On one of these pages, with nothing else chosen.
  const at = (...pages: string[]) => pages.includes(S.page ?? '') && !S.sel && !S.filter;
  const turn = (snap.pedidos ?? []).filter((p) => p.turn).length;
  const entries: Array<QuickEntry | false> = [
    {
      name: 'Hoy',
      icon: icon(<path d="M3 12h4l3-8 4 16 3-8h4" />),
      data: { 'data-home': 'true' },
      on: !S.sel && !S.page && !S.filter,
      go: goHome,
    },
    {
      name: 'Corriendo ahora',
      icon: icon(
        <>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v4l3 2" />
        </>,
      ),
      data: { 'data-filter': 'running' },
      on: S.filter === 'running',
      go: () => chooseFilter('running'),
      count: snap.items.filter((item) => item.status === 'running').length,
      filters: true,
    },
    {
      name: 'En cola',
      icon: icon(<path d="M4 6h16M4 12h16M4 18h10" />),
      data: { 'data-filter': 'queue' },
      on: S.filter === 'queue',
      go: () => chooseFilter('queue'),
      count: snap.runner.queue.length,
      filters: true,
    },
    Boolean(snap.reviews) && {
      name: 'Reviews',
      icon: icon(<path d="m5 12 5 5L19 7" />),
      data: { 'data-reviews': 'true' },
      on: at('reviews'),
      go: () => openReviews(),
      count: snap.reviews?.asked.length || '',
    },
    Boolean(snap.portalAdmin || snap.pedidosTotal) && {
      name: 'Pedidos',
      icon: REQUESTS_ICON,
      data: { 'data-portal': 'true' },
      on: at('pedidos', 'pedido'),
      go: () => openRequests(),
      count: snap.pedidos?.length || '',
      turn: turn ? (turn === 1 ? '1 te toca a ti' : `${turn} te tocan a ti`) : null,
    },
    snap.repos.length > 0 && {
      name: 'Reuniones',
      icon: icon(
        <>
          <path d="M4 6h16M4 12h10M4 18h7" />
          <circle cx="18" cy="16" r="3" />
        </>,
      ),
      data: { 'data-reuniones': 'true' },
      on: at('reuniones', 'reunion'),
      go: () => openMeetings(),
      count: snap.reunionesPorRevisar || '',
    },
    // The brief of who acts somewhere (#961).
    snap.repos.some((repo) => canDo(repo, 'acciones')) && {
      name: 'Seguimiento',
      icon: icon(<path d="M20 12a8 8 0 1 1-2.5-5.8M20 3v4.5h-4.5M12 8v4.5l3 1.5" />),
      data: { 'data-following': 'true' },
      on: at('seguimiento'),
      go: () => openFollowing(),
    },
    Boolean(snap.despliegues) && {
      name: 'Despliegues',
      icon: icon(<path d="M12 3v12M7 10l5 5 5-5M5 20h14" />),
      data: { 'data-dep-page': 'true' },
      on: at('despliegues'),
      go: () => openDeploys(),
      count: depGoing() ? 'en curso' : '',
    },
    Boolean(snap.metrics) && {
      name: 'Métricas',
      icon: icon(<path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />),
      data: { 'data-mt-page': 'true' },
      on: at('metricas'),
      go: () => openMetrics(),
    },
  ];

  return entries.filter((entry) => entry !== false);
}

export function Quick() {
  if (S.page === 'ajustes') return <AjNav />;

  return <QuickList entries={quickEntries()} />;
}
