import { progressText, projectItems, type Project } from '@apps/dashboard/src/lib/projects.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { AJ_SECTIONS, goHome, openProject, openSettings, repoShort, S, select, toggleRail } from '../state.js';
import { VersionBadge } from '../version/VersionBadge.js';
import { currentWorkspace, initials, workspaceColor } from '../workspace.js';
import { ajSections } from './AjNav.js';
import { isListed, listedProjects } from './listed.js';
import { ProjectMark, projectNews, projectWorking } from './ProjectRow.js';
import { quickEntries } from './Quick.js';
import { QuickRail } from './QuickList.js';
import { RailButton } from './RailButton.js';
import { isSlicePage } from './SliceMark.js';
import { itemDetail, NewsDot, StateMark } from './StateMark.js';

// The sidebar folded (#1077): the workspace, the pages and the work of each
// repo, as icons that tell their name and how they stand when pointed at. What filters the list
// (Corriendo ahora, En cola, the search) is in the unfolded one.

export const UNFOLD = 'Desplegar la barra lateral';

const projectDetail = (p: Project) => `${p.title}\n${capital(p.term.one)}: ${progressText(p)}`;

function Work({ repo }: { repo: string }) {
  const projects = listedProjects();
  const inProject = new Set(projects.flatMap(projectItems));
  const own = projects.filter((p) => p.repo === repo && !p.finished);
  const items = S.snap!.items.filter((item) => item.repo === repo && isListed(item) && !inProject.has(item.id));
  if (!own.length && !items.length) return null;

  return (
    <div className="rail-repo" role="group" aria-label={repoShort(repo)}>
      {own.map((p) => (
        <RailButton
          key={p.id}
          name={p.title}
          detail={projectDetail(p)}
          on={(S.page === 'proyecto' && S.proj === p.id) || projectItems(p).includes(S.sel ?? '')}
          go={() => openProject(p.id)}
        >
          <ProjectMark label={capital(p.term.one)} working={projectWorking(p)} closed={p.closedReason} />
          <NewsDot news={projectNews(p)} />
        </RailButton>
      ))}
      {items.map((item) => (
        <RailButton
          key={item.id}
          name={item.title}
          detail={itemDetail(item)}
          on={S.sel === item.id || (item.slices ?? []).some((slice) => isSlicePage(item, slice, S.sel))}
          go={() => void select(item.id)}
        >
          <StateMark item={item} still={S.sel === item.id} />
          <NewsDot news={item.news} />
        </RailButton>
      ))}
    </div>
  );
}

// Ajustes has its own, as in the unfolded sidebar.
function Settings() {
  return (
    <>
      <RailButton name="Volver al tablero" go={goHome}>
        <svg viewBox="0 0 24 24">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </RailButton>
      {ajSections().map((sec) => (
        <RailButton key={sec} name={AJ_SECTIONS[sec].name} on={S.aj.sec === sec} go={() => openSettings(sec, null)}>
          <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: AJ_SECTIONS[sec].icon }} />
        </RailButton>
      ))}
    </>
  );
}

export function UnfoldButton() {
  return (
    <button type="button" className="rail-open" title={`${UNFOLD} ([)`} aria-label={UNFOLD} aria-keyshortcuts="[" onClick={toggleRail}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m9 6 6 6-6 6" />
      </svg>
    </button>
  );
}

export function Rail() {
  const workspace = currentWorkspace() ?? { slug: '', name: 'ronin' };

  return (
    <div className="rail-col">
      <button type="button" title={`${UNFOLD} ([)`} aria-label={`${workspace.name}: ${UNFOLD.toLowerCase()}`} onClick={toggleRail}>
        <VersionBadge>
          <span className="ws-av" style={{ background: workspaceColor(workspace.slug) }} aria-hidden="true">
            {initials(workspace.name)}
          </span>
        </VersionBadge>
      </button>
      <div className="rail-list">
        {S.page === 'ajustes' ? (
          <Settings />
        ) : (
          <>
            <QuickRail entries={quickEntries()} />
            {S.snap!.repos.map((repo) => (
              <Work key={repo} repo={repo} />
            ))}
          </>
        )}
      </div>
      <UnfoldButton />
    </div>
  );
}
