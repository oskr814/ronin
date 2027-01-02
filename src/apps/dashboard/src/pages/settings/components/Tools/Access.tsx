import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { useReload, type Tool } from './query.js';

// Who may ask a tool (#1670): everyone in the workspace, whatever its
// credential sees, or each one what the repositories they see have of it.

const LEVELS: Array<[Tool['access'], string]> = [
  ['workspace', 'Todo el workspace'],
  ['repos', 'Según sus repositorios'],
];

const SAYS: Record<Tool['access'], string> = {
  workspace: 'En el chat, cualquiera del workspace puede ver todo lo que ve la credencial. Si algo no debe verse, conviene una credencial más limitada.',
  repos: 'Cada persona consulta lo de los repositorios que puede ver, según la pestaña Acceso. Una corrida, solo lo del suyo.',
};

export function Access({ slug, tool }: { slug: string; tool: Tool }) {
  const shell = useShell();
  const change = useChange();
  const reload = useReload(slug);

  const save = (access: Tool['access']) =>
    change(async () => {
      if (access === tool.access) return;
      await ok(client.api.settings.workspaces[':slug'].tools[':id'].access.$post({ param: { slug, id: tool.id }, json: { access } }));
      await reload();
      shell.toast('Guardado: vale desde la próxima consulta.');
    });

  return (
    <Sec title="Quién puede consultarla">
      <Row
        label={
          <span className="aj-seg" role="group" aria-label="Quién puede consultarla">
            {LEVELS.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={tool.access === id} onClick={() => void save(id)}>
                {label}
              </button>
            ))}
          </span>
        }
        desc={SAYS[tool.access]}
      />
    </Sec>
  );
}
