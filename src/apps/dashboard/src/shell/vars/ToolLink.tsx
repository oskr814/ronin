import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { useShell } from '../hooks.js';

// From the card that connected a tool (#1670) to its page in Ajustes.
export function ToolLink({ tool }: { tool: NonNullable<ChatActionView['tool']> }) {
  const shell = useShell();

  const at = `${tool.workspace}/herramientas/${tool.slug}`;

  return (
    <a
      className="cv-next"
      href={`/ajustes/workspaces/${at}`}
      onClick={(e) => {
        e.preventDefault();
        shell.openSettings('workspaces', at);
      }}
    >
      Ver {tool.name}
    </a>
  );
}
