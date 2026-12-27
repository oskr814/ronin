// What was agreed, a line each: its topic and what was decided.
export function Agreed({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="mr-said">
      {rows.map(([topic, decision], i) => (
        <div key={i}>
          <dt>{topic}</dt>
          <dd>{decision}</dd>
        </div>
      ))}
    </dl>
  );
}

// The same in the card of what comes next, with its title.
export function AgreedIn({ rows, title = 'Lo acordado' }: { rows: Array<[string, string]>; title?: string }) {
  if (!rows.length) return null;

  return (
    <div className="pd-agreed">
      <h4>{title}</h4>
      <Agreed rows={rows} />
    </div>
  );
}
