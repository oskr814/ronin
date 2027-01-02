import { switchSource, type SourceView } from '@apps/dashboard/src/lib/brief.js';
import { useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { Row, Sec, Switch, useChange } from '@apps/dashboard/src/pages/settings/parts.js';

const SAYS: Record<SourceView['kind'], string> = {
  work: 'Lo que espera a alguien y no se mueve.',
  main: 'Sus checks, en cada repositorio.',
  sentry: 'Errores nuevos o que crecieron.',
  tsuga: 'Errores nuevos o que crecieron.',
  sonarqube: 'El quality gate y los hallazgos nuevos.',
  grafana: 'Las alertas activas.',
  jenkins: 'Los builds y las pruebas que fallan.',
  api: 'Lo que se puede consultar en ella.',
};

// What's looked at, the same for everyone in the workspace.
export function Sources({ sources, admin }: { sources: SourceView[]; admin: boolean }) {
  const shell = useShell();
  const change = useChange();
  const workspace = useSnapshot().workspaces?.current;
  const toggle = (source: SourceView) =>
    change(async () => {
      await switchSource(source.id, !source.on);
      shell.toast('Guardado.');
    });

  return (
    <Sec title="Qué se revisa" lead={`Para todo el workspace.${admin ? '' : ' Lo cambia un administrador.'}`}>
      {sources.map((source) => (
        <Row
          key={source.id}
          label={source.name}
          desc={source.paused ? 'En pausa en Ajustes.' : SAYS[source.kind]}
          ctl={<Switch on={source.on} label={source.name} disabled={!admin} onToggle={() => void toggle(source)} />}
        />
      ))}
      {admin && workspace && (
        <Row
          label="Otra herramienta"
          desc="Sentry, Grafana, Jenkins u otra API."
          ctl={
            <button type="button" className="btn-s" onClick={() => shell.openSettings('workspaces', `${workspace}/herramientas`)}>
              Conectar
            </button>
          }
        />
      )}
    </Sec>
  );
}
