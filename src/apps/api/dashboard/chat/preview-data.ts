import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { can } from '@domains/access/team.js';
import type { Access } from '@domains/access/types.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import { stopAnswer } from '@domains/chat/lifecycle.js';
import { claimRow, dataOf, lastDataIn, loadingIn, tellData } from '@domains/chat/preview-data.js';
import { openConversation, workingOn } from '@domains/chat/store.js';
import type { ChatMessage, Conversation } from '@domains/chat/types.js';
import { openSessionOf } from '@domains/previews/live-edit/store.js';
import { launchPreviewWorker } from '@domains/previews/preview.js';
import { repoGithub } from '../items/github.js';
import { placeOf } from './place.js';
import type { ChatMessageView } from './types.js';

// The data of a preview in its conversation (#1586): its rows as the page
// draws them, and what's done to them from there. The preview's worker
// writes them (domains/chat/preview-talk.ts).

interface Who {
  access: Access;
  login: string;
}

// Without the SQL. One that can't be tried again says so.
export function dataRowsOf(m: Pick<ChatMessage, 'event'>): ChatMessageView['data'] {
  const data = dataOf(m);

  return data?.rows.map((row) => (row.state === 'failed' && !data.failed?.[row.id] ? { ...row, final: true as const } : row));
}

// Where a datum's screen opens (`?page=`), while that preview is up.
export async function previewDoor(db: Db, conversation: string): Promise<string | null> {
  const data = await lastDataIn(db, conversation);
  const session = data && (await openSessionOf(db, data.repo, data.pr));

  return session ? `/api/live/${encodeURIComponent(session.id)}/enter` : null;
}

// Where a preview tells its data: its pull request's conversation, opened if
// nobody wrote there yet. Never keeps it from coming up.
export async function conversationOfPreview(db: Db, entry: RepoEntry, pr: number): Promise<{ conversation?: string }> {
  try {
    const place = placeOf(entry.productRepo, { kind: 'pr', number: pr }, await repoGithub(entry));

    return { conversation: (await openConversation(db, entry.productRepo, place)).id };
  } catch (error) {
    log.error(`tablero: no se pudo abrir la conversación de la preview de ${entry.productRepo}#${pr}`, error);

    return {};
  }
}

// Detener: the answer to the person, or, without one, the data on its way.
export async function stopIn(db: Db, conversation: Conversation, who: Who): Promise<void> {
  const answering = await workingOn(db, conversation.id, who.login);
  if (answering === null && (await stopData(db, conversation, who))) return;

  await stopAnswer(db, conversation, who.login);
}

// The data stays as far as it got. False when none is loading.
export async function stopData(db: Db, conversation: Conversation, { access, login }: Who): Promise<boolean> {
  const loading = await loadingIn(db, conversation.id);
  if (!loading) return false;

  const { repo, pr } = loading;
  if (!can(access, repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });

  tellData(db, repo, pr, 'stop');
  log.info(`tablero: ${login} detuvo la carga de datos de la preview de ${repo}#${pr}`);

  return true;
}

// Volver a intentar, on a datum that failed.
export async function retryDatumIn(db: Db, conversation: Conversation, row: string, { access, login }: Who): Promise<void> {
  if (!conversation.repo || !can(access, conversation.repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });

  const data = await claimRow(db, conversation, row);
  if (!data) throw new DomainError('Ese dato ya no se puede volver a intentar.', { status: 409 });

  launchPreviewWorker({ repo: data.repo, prNumber: data.pr, action: 'retry-data', conversation: conversation.id, row });
  log.info(`tablero: ${login} volvió a intentar un dato de la preview de ${data.repo}#${data.pr}`);
}
