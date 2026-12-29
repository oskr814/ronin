import { stateWord } from '@apps/dashboard/src/lib/state-words.js';
import { useRepoColor, useSession, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { FollowButton } from '@apps/dashboard/src/lib/follows.js';
import { ProjectIcon, projectKindText, shortKey } from '@apps/dashboard/src/lib/projects.js';
import { ProgressRing } from '@ui/components/progress-ring/ProgressRing.js';
import { openIssue } from '@apps/dashboard/src/shell/sidebar/ProjectRow.js';
import { ImportButton } from '@apps/dashboard/src/pages/imports/ImportButton.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { RefreshButton } from './RefreshButton.js';
import { changesShown, type ProjectPage } from './model.js';

// How it was closed there (#1617).
const TONE = { completed: 'ok', not_planned: 'idle' } as const;

// A project's head (#954): what it is in its tracker («Épico de JIRA»), its
// title and its key, its state there, how many of its issues are done and
// how many have a change open, if any. One made for a spec (#1141) goes to its issue.
export function Head({ p, marking, onImported }: { p: ProjectPage; marking: boolean; onImported: () => void }) {
  const repoColor = useRepoColor();
  const session = useSession();
  // Some of its issues aren't ronin's yet (#1292).
  const missing = p.issues.some((i) => !i.inRonin);
  const snap = useSnapshot();
  const w = useWords()(p.repo);
  const itemOf = (id: string) => snap.items.find((i) => i.id === id);
  const done = p.issues.filter((i) => i.done).length;
  const withChange = p.issues.filter((i) => changesShown(i, itemOf(i.item)).some((c) => c.state === 'open' || c.state === 'draft')).length;
  const running = p.issues.filter((i) => itemOf(i.item)?.status === 'running' || i.now === 'running');
  return (
    <div className="head">
      <div className="crumb">
        <i style={{ background: repoColor(p.repo) }} />
        {p.repo} · {projectKindText(p)}
        <FollowButton entry={{ item: p.id, kind: 'project', repo: p.repo, title: p.title }} />
      </div>
      <div className="row">
        <h1>
          {p.title}
          {p.key ? (
            <>
              {' '}
              <span className="n">{shortKey(p.key)}</span>
            </>
          ) : null}
        </h1>
        <div className="hbtns">
          {missing && session.can(p.repo, 'acciones') ? (
            <ImportButton quiet={marking} what={{ item: p.id, name: p.title, repo: p.repo, tracker: p.trackerName }} onDone={onImported} />
          ) : null}
          <RefreshButton id={p.id} />
        </div>
      </div>
      <div className="state">
        {p.state ? (
          <span className={`chip ${p.closedReason ? TONE[p.closedReason] : 'plain'}`}>
            {p.closedReason ? <ProjectIcon label={capital(p.term.one)} closed={p.closedReason} /> : null}
            {stateWord(p.state)}
          </span>
        ) : null}
        {p.issues.length > 0 && p.issues.every((i) => !i.inRonin) ? <span className="chip idle">sin importar</span> : null}
        {p.specs.map((s) => (
          <button key={s.item} className="chip plain goped" title={s.title} onClick={() => openIssue(p, s)}>
            del spec {shortKey(s.key)}
          </button>
        ))}
        {running.length > 2 ? (
          <span className="chip run">{running.length} en curso</span>
        ) : (
          running.map((i) => (
            <span key={i.item} className="chip run">
              En curso: {shortKey(i.key)}
            </span>
          ))
        )}
        <span>
          <span className="ring-c">
            <ProgressRing done={done} total={p.issues.length} />
            {done} / {p.issues.length} {p.issues.length === 1 ? 'completado' : 'completados'}
          </span>
        </span>
        {withChange > 0 ? (
          <span>
            {withChange} con {w.change.one} abierto
          </span>
        ) : null}
      </div>
    </div>
  );
}
