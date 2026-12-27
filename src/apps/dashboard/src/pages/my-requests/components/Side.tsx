import { Fragment, useState } from 'react';
import { S } from '@apps/dashboard/src/shell/state/store.js';
import { logout } from '@apps/dashboard/src/shell/state/routes.js';
import { toggleTheme } from '@apps/dashboard/src/shell/WorkspaceMenu.js';
import { FoldButton } from '@apps/dashboard/src/shell/sidebar/FoldButton.js';
import { QuickList, QuickRail, REQUESTS_ICON, type QuickEntry } from '@apps/dashboard/src/shell/sidebar/QuickList.js';
import { initials } from '@apps/dashboard/src/shell/workspace.js';
import { UnfoldButton } from '@apps/dashboard/src/shell/sidebar/Rail.js';
import { RailButton } from '@apps/dashboard/src/shell/sidebar/RailButton.js';
import { GroupHead, SideRow } from '@apps/dashboard/src/shell/sidebar/Rows.js';
import { turnFirst } from '@apps/dashboard/src/pages/requests/components/Requests/RequestsTable.js';
import type { Me, Row } from '../api.js';
import { appKey, isClosed, isWorked, stateOf, turnsOf } from '../model.js';
import type { Place } from '../path.js';
import { Mails } from './Mails.js';

const UPDATES_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 5h16v14H4zM8 9h8M8 13h5" />
  </svg>
);

const dotOf = (r: Row) => `dot ${isWorked(r) ? 'live' : stateOf(r)[0]}`;

// The sidebar of the role Pedidos (#1467): the team's (shell/sidebar), with
// what this API gives. Where theirs has each repo's issues, here each
// application's requests still going; and at the foot, their account.
export function Side({ me, rows, place, go }: { me: Me; rows: Row[]; place: Place; go: (path: string) => void }) {
  const [mails, setMails] = useState(false);
  const [dark, setDark] = useState(document.documentElement.dataset.theme !== 'light');
  const open = turnFirst(
    rows.filter((r) => !isClosed(r)),
    () => false,
    (r) => r.updatedAt,
  );
  const orgs = [...new Set(me.apps.map((a) => a.org))];
  const brand = orgs.length === 1 ? orgs[0]! : 'Pedidos';
  const groups = me.apps
    .map((a, i) => ({
      key: appKey(a),
      name: orgs.length > 1 ? `${a.org} · ${a.name}` : a.name,
      color: `var(--repo-${i % 4})`,
      rows: open.filter((r) => r.repo === a.repo && r.app === a.app),
    }))
    .filter((g) => g.rows.length);
  // One whose application they no longer have is still theirs.
  const rest = open.filter((r) => !groups.some((g) => g.rows.includes(r)));
  if (rest.length) groups.push({ key: 'rest', name: 'Otras aplicaciones', color: 'var(--faint)', rows: rest });
  const isOn = (r: Row) => place.page === 'request' && place.n === r.number;
  const entries: QuickEntry[] = [
    { name: 'Pedidos', icon: REQUESTS_ICON, on: place.page !== 'updates', go: () => go('/pedidos'), count: open.length || '', turn: turnsOf(open) },
    { name: 'Novedades', icon: UPDATES_ICON, on: place.page === 'updates', go: () => go('/novedades'), count: me.updates || '' },
  ];

  return (
    <aside className="side" aria-label="Pedidos">
      <div className="brand">
        <div className="mr-brand">
          <span className="ws-av" style={{ background: 'var(--repo-0)' }} aria-hidden="true">
            {initials(brand)}
          </span>
          <b>{brand}</b>
        </div>
        <span className="seal" aria-hidden="true">
          浪人
        </span>
        <FoldButton />
      </div>
      <QuickList entries={entries} />
      <div className="tree">
        {groups.map((g) => (
          <Fragment key={g.key}>
            <GroupHead color={g.color} name={g.name} count={g.rows.length} />
            {g.rows.map((r) => (
              <SideRow
                key={r.number}
                mark={<span className={dotOf(r)} />}
                title={r.title}
                current={isOn(r)}
                sub={
                  <>
                    <span className="pd-pn">P-{r.number}</span>· {stateOf(r)[1]}
                  </>
                }
                open={() => go(`/pedidos/${r.number}`)}
              />
            ))}
          </Fragment>
        ))}
        {!open.length && <div className="grp-empty">Ningún pedido abierto.</div>}
      </div>
      <div className="mr-me">
        <div className="who">
          <b>{S.asker?.name || me.name}</b>
          <small>{me.email}</small>
        </div>
        <button type="button" className="link" onClick={() => setMails(true)}>
          Correos
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            toggleTheme();
            setDark(!dark);
          }}
        >
          {dark ? 'Tema claro' : 'Tema oscuro'}
        </button>
        <button type="button" className="link" onClick={() => void logout()}>
          Salir
        </button>
      </div>
      {S.rail && (
        <div className="rail-col">
          <div className="rail-list">
            <QuickRail entries={entries} />
            {groups.map((g) => (
              <div key={g.key} className="rail-repo" role="group" aria-label={g.name}>
                {g.rows.map((r) => (
                  <RailButton key={r.number} name={`P-${r.number} · ${r.title}`} on={isOn(r)} go={() => go(`/pedidos/${r.number}`)}>
                    <span className={dotOf(r)} />
                  </RailButton>
                ))}
              </div>
            ))}
          </div>
          <UnfoldButton />
        </div>
      )}
      {mails && <Mails me={me} close={() => setMails(false)} />}
    </aside>
  );
}
