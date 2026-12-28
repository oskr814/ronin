import { useCommonWords, useRepoColor, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Avatar } from '@apps/dashboard/src/pages/item/model.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { totalOf, type RepoReviews, type Reviews } from '@apps/dashboard/src/pages/reviews/model.js';

const AGES = [
  ['fresh', 'Nuevos', 'var(--ok)'],
  ['day', 'Más de 1 día', 'var(--warn)'],
  ['old', 'Más de 3 días', 'var(--crit)'],
] as const;

// The ones with nothing waiting only fill up to this many rows.
const ROWS = 5;

// How much each repo has waiting for a review, by how long it has, and who
// has the most of it. The bars share a scale: the repo with the most fills it.
export function ReposCard({ reviews }: { reviews: Reviews }) {
  const shell = useShell();
  const { me } = useSession();
  const words = useCommonWords().change;
  const repos = [...reviews.repos].sort((a, b) => totalOf(b) - totalOf(a)).filter((r, i) => totalOf(r) > 0 || i < ROWS);
  const most = totalOf(repos[0] ?? { repo: '', fresh: 0, day: 0, old: 0 });
  // Nobody waits for anybody: nothing to say.
  if (!most) return null;

  const { overloaded } = reviews;
  return (
    <div className="card rr-card">
      <h2>Tus repositorios</h2>
      <div className="rr-row rr-head" aria-hidden="true">
        <span>Repositorio</span>
        <span>Esperan una review</span>
        <span>Total</span>
        <span>Más carga</span>
      </div>
      {repos.map((r) => (
        <RepoRow key={r.repo} r={r} most={most} busy={overloaded?.name} words={words} />
      ))}
      <div className="legend">
        {AGES.map(([key, label, color]) => (
          <span key={key}>
            <i style={{ background: color }} />
            {label}
          </span>
        ))}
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

function RepoRow({ r, most, busy, words }: { r: RepoReviews; most: number; busy: string | undefined; words: { one: string; many: string } }) {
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
      <span className="rr-total">
        {total} {total === 1 ? words.one : words.many}
      </span>
      <span className={`rr-most ${r.busiest ? '' : 'none'}`}>
        {r.busiest ? (
          <>
            <Avatar login={r.busiest.name} />
            {r.busiest.name} <b className={r.busiest.name === busy ? 'busy' : ''}>{r.busiest.count}</b>
          </>
        ) : (
          'Sin pendientes'
        )}
      </span>
    </div>
  );
}
