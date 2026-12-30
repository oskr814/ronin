import type { ReactNode } from 'react';

// The changes asked of ronin not sent yet, over a conversation's box: how
// many and where to see them. The same in the dashboard's chat and the
// preview's: they're sent or discarded in one place, Archivos.
export function Unsent({ count, see }: { count: number; see: ReactNode }) {
  return (
    <div className="cv-unsent">
      <b>{count === 1 ? '1 cambio sin enviar' : `${count} cambios sin enviar`}</b>
      {see}
    </div>
  );
}
