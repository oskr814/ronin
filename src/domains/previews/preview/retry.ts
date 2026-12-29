import { log } from '@platform/logger.js';
import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import type { PreviewData } from '../types.js';
import { runningApp, savedSql } from './adjust.js';
import { pieceLine, type DataPiece } from './answer.js';
import type { PreviewChange } from './change.js';
import { entryOf, ownBody } from './data.js';
import { previewDatabase, runPiece } from './database.js';
import { shortError, type DataLoad } from './load.js';
import { addToSaved, savedData, type ReadyData } from './saved.js';
import { patchPreview, readPreviewOf } from './state.js';
import { writeData, type FailedRow } from './write.js';

const EMPTY: ReadyData = { preparado: [], noPreparado: [] };
const readyOf = (data: PreviewData | undefined): ReadyData => (!data || 'error' in data ? EMPTY : data);

// Volver a intentar, on a datum that failed (#1586): its SQL again as it is,
// since what it needed may be there now; if it isn't enough, the agent puts
// it right. Its row in the conversation tells how it ends. The caller holds
// the preview's lock.
export async function retryDatum(prNumber: number, pr: PreviewChange, load: DataLoad, row: FailedRow): Promise<void> {
  const { id, ...failed } = row;
  try {
    const state = await readPreviewOf(prNumber);
    if (state?.status !== 'up') return load.fail(id, { ...failed, error: 'la preview ya no está arriba' });

    const session = await runningApp(prNumber, state);
    const db = await previewDatabase(session.dir);
    if (!db) return load.fail(id, failed);

    const before = readyOf(state.data);
    const piece = { ...failed.piece, ...(failed.done ? { from: failed.done } : {}) };
    const ran = await load.run(id, piece, (n) => runPiece(session.dir, db, piece.sql, n));
    if (!ran) return load.fail(id, failed);

    const done: DataPiece[] = [];
    if (!('error' in ran)) done.push(ran.piece);
    else {
      const saved = await savedData(prNumber, session.appName).catch(() => null);
      const written = await withRunGroup(previewRunGroup(prNumber), () =>
        writeData({
          prNumber,
          pr,
          body: ownBody(pr.body),
          session,
          db,
          load,
          failed: [{ ...ran, id }],
          adjust: { request: `Falta dejar listo: ${piece.what}`, previous: before, sql: savedSql(saved?.entries ?? []) },
        }),
      );
      done.push(...(written?.pieces ?? []));
      if (load.pending().some((r) => r.id === id)) load.fail(id, ran);
    }
    if (!done.length) return;

    const lines = done.filter((p) => !p.change).map(pieceLine);
    const data = {
      ...before,
      preparado: [...before.preparado, ...lines],
      noPreparado: before.noPreparado.filter((line) => !line.startsWith(`${failed.piece.what}: `)),
    };
    delete data.seedOnly;
    await addToSaved(prNumber, session.appName, done.map(entryOf), data);
    await patchPreview(prNumber, { data });
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo volver a intentar un dato`, error);
    load.fail(id, { ...failed, error: shortError((error as Error).message) });
  } finally {
    load.end();
  }
}
