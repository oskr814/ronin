import { useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { useNow } from '@ui/time.js';
import { OwnCard } from './components/Reviews/OwnCard.js';
import { ReposCard } from './components/Reviews/ReposCard.js';
import { AskedRows } from './components/Reviews/Rows.js';
import { lateText } from './model.js';

// Reviews: the ones asked of the person, whoever opened the pull request,
// and whom their own wait for. All from the shell's snapshot.
export function Reviews() {
  const { reviews } = useSnapshot();
  const now = useNow();
  if (!reviews) return null;

  const { asked, own } = reviews;
  const late = lateText(asked, now);

  return (
    <div className="today rw">
      <h1>Reviews</h1>
      <p className="lead">{asked.length ? `${asked.length} ${asked.length === 1 ? 'espera' : 'esperan'} tu review. ${late}` : 'Ninguna review te espera.'}</p>
      <div className="card">
        <h2>
          Te las pidieron<span className="c">{asked.length || 'nada'}</span>
        </h2>
        <div className="att">{asked.length ? <AskedRows rows={asked} now={now} /> : <div className="none">Ninguna.</div>}</div>
      </div>
      <OwnCard rows={own} now={now} />
      <ReposCard reviews={reviews} />
    </div>
  );
}
