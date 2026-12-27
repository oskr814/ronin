import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { FilterBar } from '@apps/dashboard/src/pages/requests/components/Requests/FilterBar.js';
import { RequestsTable, turnFirst, type RequestLine } from '@apps/dashboard/src/pages/requests/components/Requests/RequestsTable.js';
import { Search } from '@apps/dashboard/src/pages/requests/components/Requests/Search.js';
import { phaseOf } from '@apps/dashboard/src/pages/requests/phases.js';
import type { Row } from '../api.js';
import { askedOf, FILTERS, inFilter, matches, stateOf, type Filter } from '../model.js';

const EMPTY: Record<Filter, string> = {
  pend: 'No hay pedidos pendientes.',
  turn: 'Nada espera por ti.',
  cerrados: 'Todavía no hay pedidos cerrados.',
  todos: 'Todavía no hay pedidos.',
};

function State({ r }: { r: Row }) {
  const [cls, label] = stateOf(r);

  return <span className={`chip ${cls}`}>{label}</span>;
}

const line = (r: Row): RequestLine => ({
  number: r.number,
  title: r.title,
  turn: r.turn,
  priority: r.prioritized,
  bug: r.kind === 'error',
  asked: askedOf(r),
  sub: r.appName,
  state: <State r={r} />,
  steps: phaseOf(r),
  at: r.updatedAt,
});

// Their requests (#1467), a row each, which opens it: what waits for them
// and what's still going first, by the filters.
export function List({ rows, open }: { rows: Row[]; open: (n: number) => void }) {
  const [filter, setFilter] = useViewState<Filter>('my-requests.filter', 'pend');
  const [q, setQ] = useViewState('my-requests.q', '');
  const found = turnFirst(
    q.trim() ? rows.filter((r) => matches(q, r)) : rows,
    (r) => r.prioritized,
    (r) => r.updatedAt,
  );
  const shown = found.filter((r) => inFilter(filter, r));

  return (
    <div className="today pd">
      <h1>Pedidos</h1>
      {rows.length > 0 && <Search q={q} change={setQ} placeholder="Buscar un pedido (número, título o aplicación)" />}
      <FilterBar filters={FILTERS} filter={filter} count={(id) => found.filter((r) => inFilter(id, r)).length} pick={setFilter} />
      {shown.length ? (
        <RequestsTable rows={shown.map(line)} open={open} />
      ) : (
        <Nothing q={q.trim()} elsewhere={filter === 'todos' ? 0 : found.length} filter={filter} clear={() => setQ('')} all={() => setFilter('todos')} />
      )}
    </div>
  );
}

// Why there's none, with the way out when it's the search.
function Nothing({ q, elsewhere, filter, clear, all }: { q: string; elsewhere: number; filter: Filter; clear: () => void; all: () => void }) {
  if (!q) return <p className="m">{EMPTY[filter]}</p>;

  return elsewhere ? (
    <p className="m">
      Ninguno coincide aquí. Hay {elsewhere} en{' '}
      <button className="link" onClick={all}>
        Todos
      </button>
      .
    </p>
  ) : (
    <p className="m">
      Ningún pedido coincide con «{q}».{' '}
      <button className="link" onClick={clear}>
        Borrar la búsqueda
      </button>
    </p>
  );
}
