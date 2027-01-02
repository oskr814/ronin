import type { ReactNode } from 'react';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';

// A page of a workspace, at its address: `contoso`, `contoso/herramientas/sentry`.
export function PageLink({ to, className, children, ...data }: { to: string; className?: string; children: ReactNode; [attr: `data-${string}`]: string }) {
  const shell = useShell();

  return (
    <a
      {...data}
      className={className}
      href={`/ajustes/workspaces/${to}`}
      onClick={(event) => {
        event.preventDefault();
        shell.openSettings('workspaces', to);
      }}
    >
      {children}
    </a>
  );
}
