import { useMemo, useReducer } from 'react';
import { useBrief, useFollowing } from '@apps/dashboard/src/lib/brief.js';
import { ChangeContext, makeChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Mine } from './components/Following/Mine.js';
import { Rules } from './components/Following/Rules.js';
import { Tasks } from './components/Following/Tasks.js';
import { Sources } from './components/Following/Sources.js';

// Seguimiento (#961): what's looked at without asking, and when each person is told.
export function Following() {
  const shell = useShell();
  const [drawn, redraw] = useReducer((n: number) => n + 1, 0);
  const change = useMemo(() => makeChange(shell.unauthorized, shell.toast, redraw), [shell]);
  const { data: brief, error } = useBrief();
  const following = useFollowing(Boolean(brief?.can));
  const view = following.data;
  const failed = error ?? following.error;

  return (
    <div className="today">
      <div className="aj-col fw">
        <h1>Seguimiento</h1>
        <p className="lead">Lo que se revisa solo, y cuándo te lo cuenta.</p>
        {failed ? (
          <div className="empty">{failed.message}</div>
        ) : brief && !brief.can ? (
          <div className="empty">Hace falta poder actuar en un repositorio del workspace.</div>
        ) : !brief || !view ? (
          <div className="empty">Cargando…</div>
        ) : (
          <ChangeContext.Provider value={change}>
            <Mine key={drawn} brief={brief} mailTo={view.mailTo} />
            <Rules rules={view.rules} />
            <Tasks />
            <Sources sources={view.sources} admin={view.admin} />
          </ChangeContext.Provider>
        )}
      </div>
    </div>
  );
}
