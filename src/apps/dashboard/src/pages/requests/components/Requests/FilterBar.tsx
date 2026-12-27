// The filters over a list of requests, with how many each has. `turn` is the
// one with what's theirs to do. Null, a separator between the groups.
export function FilterBar<F extends string>({
  filters,
  filter,
  count,
  pick,
}: {
  filters: Array<[F, string] | null>;
  filter: F;
  count: (filter: F) => number;
  pick: (filter: F) => void;
}) {
  return (
    <div className="pd-filters">
      {filters.map((f, i) => {
        if (!f) return <span key={i} className="sep" />;

        const [id, label] = f;
        const n = count(id);

        return (
          <button key={id} className={id === 'turn' && !n ? undefined : id} aria-pressed={filter === id} onClick={() => pick(id)}>
            {label}
            <span className="c">{n}</span>
          </button>
        );
      })}
    </div>
  );
}
