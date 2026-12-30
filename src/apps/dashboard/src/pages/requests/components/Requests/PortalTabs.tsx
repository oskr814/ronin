import { Glyph } from '@ui/components/Glyph.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';

// The Pedidos | Usuarios tabs atop the page, for admins: the others have only the first.
export function PortalTabs() {
  const shell = useShell();
  const session = useSession();
  if (!session.portalAdmin) return null;

  return (
    <div className="doctabs pd-ptabs" role="tablist">
      <button className="doctab" role="tab" aria-selected="true" onClick={() => shell.openRequests()}>
        Pedidos <span className="c">{session.requestsTotal}</span>
      </button>
      <button className="doctab" role="tab" title="Las cuentas de quienes piden están en Ajustes → Usuarios" onClick={() => shell.openPortalAccounts()}>
        Usuarios <Glyph name="out" />
      </button>
    </div>
  );
}
