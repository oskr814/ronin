import { useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { impactLine, repoShort, stage, StatusChip, waitsLabel, type Row } from '@apps/dashboard/src/pages/requests/model.js';
import { RequestsTable, type RequestLine } from './RequestsTable.js';

const COLUMNS = [
  { name: 'Espera a', className: 'hide-m' },
  { name: 'GitHub', className: 'hide-m hide-n pd-gh' },
];

// One page of the team's list.
export function Table({ shown }: { shown: Row[] }) {
  const shell = useShell();
  const session = useSession();
  const words = useWords();
  const many = session.repos.length > 1;
  const line = (p: Row): RequestLine => {
    const w = words(p.repo);
    const steps = stage(p, w);

    return {
      number: p.number,
      title: p.title,
      turn: p.turn,
      priority: Boolean(p.priority),
      bug: p.bug,
      sub: `${p.person} · ${p.appName}${many ? ` · ${repoShort(p.repo)}` : ''}${p.priority ? ` · ${impactLine(p.priority)}` : ''}`,
      state: <StatusChip p={p} />,
      // Amber is only what's theirs to do.
      steps: { ...steps, tone: p.turn ? 'warn' : steps.tone === 'warn' ? 'idle' : steps.tone },
      cells: [
        p.status === 'awaiting-dev' && p.turn ? (
          <span className="pd-waits decide">{waitsLabel(p, w, true)}</span>
        ) : (
          <span className="pd-waits">
            {p.running && <Dot cls="live" />}
            {waitsLabel(p, w)}
          </span>
        ),
        <>
          {p.issue ? `#${p.issue}` : p.work ? p.work.key : <span className="m">—</span>}
          {p.pr ? ` · ${capital(w.change.one)} ${w.change.ref(p.pr)}` : ''}
        </>,
      ],
      at: p.lastAt,
    };
  };

  return <RequestsTable rows={shown.map(line)} columns={COLUMNS} open={(n) => shell.openRequest(n)} />;
}
