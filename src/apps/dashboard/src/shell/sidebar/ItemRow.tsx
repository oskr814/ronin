import { useEffect } from 'react';
import { announce, useFlash } from '@apps/dashboard/src/lib/motion.js';
import { hideTip, tip } from '@apps/dashboard/src/lib/tip.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { useWords } from '../hooks.js';
import { Live } from '../Live.js';
import { ProgressRing } from '@ui/components/progress-ring/ProgressRing.js';
import { type Item, openSliceOf, projectColor, S, select } from '../state.js';
import { itemAge, itemSub } from './itemText.js';
import { SideRow } from './Rows.js';
import { groupSlices, isSlicePage, SliceMark, workingSlice } from './SliceMark.js';
import { NewsDot, NewsTag, TipMark } from './StateMark.js';

// An item's preview, by its age: ready to open, or still on its way (its
// data being prepared).
function PreviewIcon({ preview, w }: { preview: Item['preview']; w: Words }) {
  // A paused one (#898) has nothing to open: its tab says so.
  if (!preview || preview.paused) return null;
  const of = w.change.ref(preview.prNumber);
  const says = preview.preparing ? `Preview de ${of}: preparando los datos` : `Preview de ${of} lista`;
  const { onPointerMove, onPointerLeave } = tip(says);

  return (
    <svg
      className={`pv-ic ${preview.preparing ? 'run' : 'ok'}`}
      viewBox="0 0 24 24"
      role="img"
      aria-label={says}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onClick={hideTip}
    >
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  );
}

// The portal request an issue came from (#132), while it's still going:
// the request itself is on Pedidos del portal.
const pedidoOf = (item: Item) => (item.kind === 'issue' ? (S.snap?.pedidos ?? []).find((p) => p.repo === item.repo && p.issue === item.number) : undefined);

// The statuses a row is highlighted for when it moves into one (#372), and
// the last one each item was seen in.
const NOTICED = ['running', 'blocked', 'waiting'];
const seenStatus = new Map<string, string>();
// The same for its news, by when each one happened.
const seenNews = new Map<string, string>();

// `hit`: the PR number the search found the issue by, whose slice shows highlighted.
export function ItemRow({ item, hit }: { item: Item; hit: number | null }) {
  const w = useWords()(item.repo);
  const flash = useFlash(item.id, item.status, seenStatus, (status) => NOTICED.includes(status));
  useEffect(() => {
    if (flash && item.status === 'blocked') announce(`${item.title}: quedó bloqueado.`);
  }, [flash, item.status, item.title]);
  const fresh = useFlash(item.id, item.news?.at ?? '', seenNews, Boolean);
  const pedido = pedidoOf(item);
  // What the agent does now; once it ends, its row says how it stands.
  const last = item.status === 'running' ? item.lastRun?.lastStep : undefined;
  // A slice's page (its issue's, its PR's) keeps its issue's slices in sight.
  const slices = groupSlices(item);
  const showSlices =
    slices.length > 0 &&
    (S.sel === item.id || slices.some((slice) => isSlicePage(item, slice, S.sel)) || item.status === 'running' || item.status === 'blocked' || hit);
  const working = workingSlice(item);
  const merged = slices.filter((s) => s.status === 'merged').length;
  // Its only slice has no row of its own: its PR's page marks the issue's.
  const current = S.sel === item.id || (!slices.length && (item.slices ?? []).some((slice) => isSlicePage(item, slice, S.sel)));
  // An issue with several slices is a group, like a tracker's project (#954): how
  // it stands, how many are merged, and its slices in its box.
  const row = (
    <SideRow
      id={item.id}
      className={`${flash || fresh ? 'flash' : ''}${item.news ? ' news' : ''}`}
      mark={<TipMark item={item} still={S.sel === item.id} />}
      title={item.title}
      current={current}
      age={
        <span className="row-end">
          <PreviewIcon preview={item.preview} w={w} />
          {slices.length ? (
            <span className="age ring-c" title={`${merged} de ${slices.length} partes mergeadas`}>
              <ProgressRing done={merged} total={slices.length} />
              {merged} / {slices.length}
            </span>
          ) : (
            <Live className="age" since={item.status === 'running' && item.lastRun ? item.lastRun.startedAt : undefined} text={itemAge(item)} />
          )}
          <NewsDot news={item.news} />
        </span>
      }
      sub={
        <>
          <NewsTag news={item.news} />
          {pedido ? (
            <span className="pd-pn" title={`Del pedido P-${pedido.number} del portal`}>
              P-{pedido.number}
            </span>
          ) : null}
          {itemSub(item, w)}
          {item.linear?.project && !S.project && (
            <>
              {' · '}
              <span className="ptag">
                <i style={{ background: projectColor(item.linear.project.id) }} />
                {item.linear.project.name}
              </span>
            </>
          )}
        </>
      }
      last={last}
      open={() => void select(item.id)}
    />
  );
  if (!showSlices) return row;

  return (
    <div className="pgroup">
      {row}
      <div className="kids">
        {slices.map((slice) => (
          <button
            key={slice.index}
            className={`kid ${hit && slice.prNumber === hit ? 'hit' : ''}`}
            data-id={item.id}
            aria-current={isSlicePage(item, slice, S.sel)}
            title={
              slice.issue
                ? `Abrir la parte ${slice.index + 1}`
                : slice.prNumber !== null
                  ? `Abrir ${w.change.the} ${w.change.ref(slice.prNumber)}`
                  : slice.index === working
                    ? `En curso: abrir ${w.issue.ref(item.number ?? '')}`
                    : undefined
            }
            onClick={() => void openSliceOf(item, slice)}
          >
            <SliceMark slice={slice} repo={item.repo} working={slice.index === working} />
            <span className="t">
              {slice.index + 1}. {slice.title}
            </span>
            <span className="age">{slice.prNumber ? w.change.ref(slice.prNumber) : slice.index === working ? 'corriendo' : ''}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
