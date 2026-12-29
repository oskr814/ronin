import { useRepoColor, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Avatar } from '@apps/dashboard/src/pages/item/model.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { totalOf, type RepoReviews, type Reviews } from '@apps/dashboard/src/pages/reviews/model.js';

const AGES = [
  ['fresh', 'Nuevos', 'var(--ok)'],
  ['day', 'Más de 1 día', 'var(--warn)'],
  ['old', 'Más de 3 días', 'var(--crit)'],
] as const;

// The ones with nothing open only fill up to this many rows.
const ROWS = 5;

// Of the open ones, how many nobody was asked to review, and the drafts.
function restText(repos: RepoReviews[]): string {
  const unasked = repos.reduce((n, r) => n + r.unasked, 0);
  const drafts = repos.reduce((n, r) => n + r.drafts, 0);

  return [unasked ? `${unasked} sin review pedida` : '', drafts ? `${drafts} ${drafts === 1 ? 'borrador' : 'borradores'}` : ''].filter(Boolean).join(' · ');
}

// Every open one of each repo, by how long it has been, how many nobody was
// asked to review, and who has the most waiting (of its team, if it has one). The bars share a scale: the repo with the most fills it.
export function ReposCard({ reviews }: { reviews: Reviews }) {
  const shell = useShell();
  const { me } = useSession();
  const repos = [...reviews.repos].sort((a, b) => totalOf(b) - totalOf(a)).filter((r, i) => totalOf(r) > 0 || i < ROWS);
  const most = repos[0] ? totalOf(repos[0]) : 0;
  // Nothing open: nothing to say.
  if (!most) return null;

  const { overloaded } = reviews;
  const rest = restText(reviews.repos);

  return (
    <div className="card rr-card">
      <h2>Tus repositorios</h2>
      <div className="rr-row rr-head" aria-hidden="true">
        <span>Repositorio</span>
        <span>Antigüedad</span>
        <span>Cuántos</span>
        <span>Más carga</span>
      </div>
      {repos.map((r) => (
        <RepoRow key={r.repo} r={r} most={most} busy={overloaded?.name} />
      ))}
      <div className="legend">
        {AGES.map(([key, label, color]) => (
          <span key={key}>
            <i style={{ background: color }} />
            {label}
          </span>
        ))}
        {rest && <span className="rr-rest">{rest}</span>}
      </div>
      {overloaded && (
        <div className="rr-busy">
          <span>
            {overloaded.name === me ? (
              `Tienes la mayor carga: ${overloaded.count} en cola.`
            ) : (
              <>
                <b>{overloaded.name}</b> necesita atención: {overloaded.count} en cola.
              </>
            )}
          </span>
          <button className="btn-s" onClick={() => shell.openItem(overloaded.oldest)}>
            {overloaded.name === me ? 'Revisar el más antiguo' : 'Ver el más antiguo'}
          </button>
        </div>
      )}
    </div>
  );
}

function RepoRow({ r, most, busy }: { r: RepoReviews; most: number; busy: string | undefined }) {
  const repoColor = useRepoColor();
  const total = totalOf(r);
  const said = AGES.filter(([key]) => r[key]).map(([key, label]) => `${label.toLowerCase()}: ${r[key]}`);

  return (
    <div className="rr-row">
      <span className="rr-name">
        <i style={{ background: repoColor(r.repo) }} />
        <span>{repoShort(r.repo)}</span>
      </span>
      <span className="rr-bar" role="img" aria-label={said.join(', ') || 'ninguno'}>
        {AGES.map(([key, , color]) => (r[key] ? <i key={key} style={{ width: `${(r[key] / most) * 100}%`, background: color }} /> : null))}
      </span>
      <span className="rr-total" title={restText([r]) || undefined}>
        {total} {total === 1 ? 'abierto' : 'abiertos'}
      </span>
      <span className={`rr-most ${r.busiest ? '' : 'none'}`}>
        {r.busiest ? (
          <>
            <Avatar login={r.busiest.name} />
            {r.busiest.name} <b className={r.busiest.name === busy ? 'busy' : ''}>{r.busiest.count}</b>
          </>
        ) : r.team ? (
          'Equipo al día'
        ) : (
          'Sin pendientes'
        )}
      </span>
    </div>
  );
}
