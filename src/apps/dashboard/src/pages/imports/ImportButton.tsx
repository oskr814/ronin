import { Suspense, useState } from 'react';
import { createPortal } from 'react-dom';
import { lazyNamed } from '@apps/dashboard/src/shell/lazy.js';
import type { ImportWhat } from './ImportDialog.js';

const ImportDialog = lazyNamed(() => import('./ImportDialog.js'), 'ImportDialog');

// Importar (#1292), in the head of what its tracker has and ronin doesn't:
// an issue, or a project with issues ronin doesn't have. `onDone` reads its page again.
export function ImportButton({ what, quiet = false, onDone }: { what: ImportWhat; quiet?: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button className={`btn-s${quiet ? '' : ' primary'}`} onClick={() => setOpen(true)}>
        Importar
      </button>
      {open && <ImportAsked what={what} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

// Its dialog, over the page: what the button opens, or an item's Acciones.
export function ImportAsked(props: { what: ImportWhat; onClose: () => void; onDone: () => void }) {
  return createPortal(
    <Suspense fallback={null}>
      <ImportDialog {...props} />
    </Suspense>,
    document.body,
  );
}
