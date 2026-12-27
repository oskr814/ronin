import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { ago, useNow } from '@ui/time.js';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';
import { agreed } from '@apps/dashboard/src/pages/requests/agreed.js';
import { AgreedIn } from '@apps/dashboard/src/pages/requests/components/page/Agreed.js';
import { Folds } from '@apps/dashboard/src/pages/requests/components/page/Folds.js';
import { PrototypeRow, RequestPage } from '@apps/dashboard/src/pages/requests/components/page/RequestPage.js';
import { phaseOf } from '@apps/dashboard/src/pages/requests/phases.js';
import type { Detail, Me } from '../api.js';
import { hhmm, historyText, stateOf, teamAsks } from '../model.js';
import type { Deciding } from './Decide.js';
import { Follow } from './Follow.js';
import { Now } from './Now.js';

// A request's page for the person who asked (#1467): the team's, with what
// comes next for them and what happened. Another person's, only to read it.
export function Request({
  d,
  mails,
  chatShown,
  onDecide,
  toList,
}: {
  d: Detail;
  mails: Me['mails'];
  chatShown: boolean;
  onDecide: (how: Deciding) => void;
  toList: () => void;
}) {
  const now = useNow();
  // Whose history is open: another request's starts folded.
  const [kept, setKept] = useViewState<number | null>('my-request.history', null);
  const [cls, label] = stateOf(d);
  const rows = agreed(d);
  // From Desarrollo on, the phases say it already.
  const said = d.advance !== null && !teamAsks(d);
  const last = d.history.at(-1);
  const text = (h: Detail['history'][number]) => historyText(h.step, d.asker !== null);

  return (
    <RequestPage
      number={d.number}
      title={d.title}
      crumb={
        <>
          <button className="link" onClick={toList}>
            Pedidos
          </button>{' '}
          / {d.appName}
        </>
      }
      actions={
        <>
          {d.asker && (d.followable || d.following) && <Follow d={d} />}
          {d.cancellable && <MoreActions items={[{ id: 'cancel', label: 'Cancelar el pedido', danger: true, onPick: () => onDecide('cancel') }]} />}
        </>
      }
      state={
        <>
          {!said && <span className={`chip ${cls}`}>{label}</span>}
          {d.prioritized && <span className="pd-tag prio">Prioritario</span>}
          {d.kind === 'error' && <span className="pd-tag">Reporte de error</span>}
          <span className="m">
            {d.asker ? `lo pidió ${d.asker}` : 'abierto'} {ago(d.createdAt, now)}
          </span>
        </>
      }
      steps={phaseOf(d)}
      asked={d.messages[0]?.text ?? ''}
      prototype={d.prototype && <PrototypeRow version={d.prototype.version} href={`/api/portal/requests/${d.number}/prototypes/${d.prototype.round}/live`} />}
    >
      {!d.asker ? (
        <Now d={d} mails={mails} chatShown={chatShown} onDecide={onDecide} />
      ) : (
        rows.length > 0 && (
          <div className="pd-now">
            <AgreedIn rows={rows} />
          </div>
        )
      )}
      <Folds
        folds={[
          {
            id: 'his',
            title: 'Historial',
            sub: last && text(last),
            body: () => (
              <ul className="mr-log">
                {[...d.history].reverse().map((h, i) => (
                  <li key={i}>
                    <span className="m">{hhmm(h.at)}</span>
                    <span>{text(h)}</span>
                  </li>
                ))}
              </ul>
            ),
          },
        ]}
        open={kept === d.number ? ['his'] : []}
        toggle={() => setKept(kept === d.number ? null : d.number)}
      />
    </RequestPage>
  );
}
