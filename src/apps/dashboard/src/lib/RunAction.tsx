import type { RunLine } from './runs.js';

// What a run did outside its folder, as ronin noted it when it did it: also
// what a script of the agent's asked for, whose command doesn't say it.

// Some are of actions there no longer are: the runs of then still show them.
const DID: Record<string, string> = {
  'git.push': 'Subió los commits',
  'pr.create': 'Abrió el cambio',
  'pr.comment': 'Comentó en el cambio',
  'pr.reply': 'Respondió un comentario',
  'pr.resolve-thread': 'Resolvió una conversación',
  'pr.update-body': 'Editó la descripción del cambio',
  github: 'Escribió en GitHub',
  'issue.comment': 'Comentó en el issue',
  'issue.create': 'Creó un issue',
  'issue.update-body': 'Editó la descripción del issue',
  'services.up': 'Levantó servicios',
  'services.run': 'Corrió en un servicio',
  'app.exec': 'Corrió en la aplicación',
  'knowledge.learn': 'Guardó lo que aprendió',
  'finding.confirm': 'Mostró un hallazgo',
  'tasks.set': 'Dejó el plan',
  'work.propose': 'Dejó la propuesta técnica',
  'result.report': 'Reportó el resultado',
};

// A general comment goes by GitHub's own path.
const didOf = (name: string, about = '') => (name === 'github' && /^POST .*\/issues\/\d+\/comments$/.test(about) ? DID['pr.comment'] : (DID[name] ?? name));

// What it did, over its steps. What only read is a number: the steps say what.
export function RunActions({ lines, by }: { lines: RunLine[]; by?: string }) {
  const actions = lines.filter((line) => line.type === 'action');
  const did = actions.filter((line) => !line.reads);
  const reads = actions.length - did.length;
  if (!did.length) return null;

  return (
    <section className="did">
      <h3>Lo que hizo afuera</h3>
      {by && <div className="m">A pedido de {by}</div>}
      {did.map((line, i) => (
        <Action key={i} line={line} />
      ))}
      {reads > 0 && <div className="m">{reads === 1 ? 'Además, una lectura' : `Además, ${reads} lecturas`}</div>}
    </section>
  );
}

function Action({ line }: { line: RunLine }) {
  const name = line.name ?? '';
  if (line.outcome !== 'ok')
    return (
      <div className="out">
        {line.outcome === 'refused' ? 'Rechazado' : 'Falló'}: {name}
        {line.error ? ` (${line.error})` : ''}
      </div>
    );

  const about = line.about ?? (line.url ? 'Abrir' : '');

  return (
    <div className="step">
      <b>{didOf(name, line.about)}</b>{' '}
      <span className="arg">
        {line.url ? (
          <a href={line.url} target="_blank" rel="noreferrer">
            {about}
          </a>
        ) : (
          about
        )}
      </span>
    </div>
  );
}
