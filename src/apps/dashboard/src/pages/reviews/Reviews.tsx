import { useCommonWords, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { useNow } from '@ui/time.js';
import { ReposCard } from './components/Reviews/ReposCard.js';
import { AskedRows, OwnRows } from './components/Reviews/Rows.js';
import { lateText } from './model.js';

// Reviews: the ones asked of the person, whoever opened the pull request,
// and whom their own wait for. All from the shell's snapshot.
export function Reviews() {
  const { reviews } = useSnapshot();
  const words = useCommonWords().change;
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
      <div className="card">
        <h2>
          Tus {words.many}
          <span className="c">{own.length || 'nada'}</span>
        </h2>
        <div className="att">{own.length ? <OwnRows rows={own} now={now} /> : <div className="none">Ninguno abierto.</div>}</div>
      </div>
      <ReposCard reviews={reviews} />
    </div>
  );
}
