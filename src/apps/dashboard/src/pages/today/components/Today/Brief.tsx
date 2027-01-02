import { useEffect } from 'react';
import { openBrief, useBrief, type BriefView } from '@apps/dashboard/src/lib/brief.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import { revealChat } from '@apps/dashboard/src/shell/state/chat.js';
import { since } from '@ui/time.js';

// The brief in Hoy (#961): its conversation opens in the chat when today's
// is there to read, once; where the chat is hidden (the phone), a row leads
// to it. And the issues it proposed, among what waits on a person.

// The one already opened: whoever starts another conversation isn't brought back.
let opened = '';

const says = (b: BriefView) =>
  b.hot || b.task
    ? 'Sin leer'
    : b.open.length
      ? `${b.open.length} ${b.open.length === 1 ? 'issue' : 'issues'} por decidir`
      : b.unread
        ? 'Sin leer'
        : `De las ${b.at}`;

export function BriefRow() {
  const { data: brief } = useBrief();
  const ready = (brief?.today || brief?.hot || brief?.task) && brief.unread ? brief.conversation : null;
  useEffect(() => {
    const key = `${ready} ${brief?.next} ${brief?.hot} ${brief?.task}`;
    if (!ready || opened === key) return;
    opened = key;
    if (!S.chat.conversation) openBrief(ready, false);
  }, [ready, brief?.next, brief?.hot, brief?.task]);

  if (!brief?.can) return null;
  const { conversation, task } = brief;
  // What a task left is there also without a brief.
  const on = brief.enabled || task !== null;
  if (!on && brief.dismissed) return null;
  if (on && (!conversation || !(brief.today || brief.hot || task || brief.open.length))) return null;

  return (
    <button type="button" className="bf-row" onClick={() => (on && conversation ? openBrief(conversation) : revealChat())}>
      {on && brief.unread && <Dot cls={brief.hot ? 'crit' : 'warn'} />}
      <span className="t">
        {on ? (brief.hot ? 'Aviso urgente' : task ? task : brief.today ? 'Resumen de hoy' : 'Resumen') : 'Un resumen cada mañana'}
        <small>{on ? says(brief) : 'Sin activar'}</small>
      </span>
    </button>
  );
}

export function BriefIssues({ now }: { now: number }) {
  const { data: brief } = useBrief();
  const first = brief?.open[0];
  const conversation = brief?.conversation;
  if (!first || !conversation) return null;
  const more = brief.open.length - 1;

  return (
    <>
      <div className="ag">Issues propuestos, esperan una decisión</div>
      <button type="button" className="arow" onClick={() => openBrief(conversation)}>
        <Dot cls="warn" />
        <span className="t">{first.title}</span>
        <span className="w">{since(now - Date.parse(first.at))}</span>
        <span className="s">{more ? `Y ${more === 1 ? 'otro más' : `otros ${more}`} · del resumen` : 'Del resumen'}</span>
      </button>
    </>
  );
}
