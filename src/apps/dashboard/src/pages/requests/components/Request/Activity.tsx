import type { Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { EntryView } from './Entry.js';

// A request's Historial: everything that happened to it, oldest first.

export function Activity({ d }: { d: Detail }) {
  const { entries, untimed } = d.activity;
  return (
    <ol className="pd-tl">
      {entries.map((e, i) => (
        <EntryView key={i} d={d} e={e} />
      ))}
      {untimed.map((ev, i) => (
        <EntryView key={`u${i}`} d={d} e={{ type: 'event', at: '', event: ev }} />
      ))}
    </ol>
  );
}
