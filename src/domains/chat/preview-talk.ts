import type { Db } from '@platform/db/db.js';
import { eventHub } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';
import { dataTarget, dataWithRow, PREVIEW_DATA, PREVIEW_DATA_CONTROL, type DataKind, type PreviewDataEvent } from './preview-data.js';
import { addMessage, findConversation, getConversation, updateMessage } from './store.js';
import type { Conversation } from './types.js';
import type { AdjustedData, PreviewData } from '@domains/previews/types.js';
import { DataLoad, shortError, type FailedPiece } from '@domains/previews/preview/load.js';
import type { FailedRow } from '@domains/previews/preview/write.js';

// What a preview's data says in its pull request's conversation as it goes in
// (#1586): one message with its rows, written again on each change. Telling
// it never fails the preview.

type Ended = PreviewData | AdjustedData | undefined;

const UP = 'La preview ya se puede usar';
const READY = 'La preview está lista';

// The message's text. `ended`: what it came to, once nothing more goes in.
export function loadText(kind: DataKind, load: Pick<DataLoad, 'rows' | 'cut' | 'base'>, ended?: { data: Ended }): string {
  const { rows, cut } = load;
  const data = ended?.data;
  const error = data && 'error' in data ? shortError(data.error) : null;
  if (kind === 'adjust') {
    if (!ended) return '';
    if (error) return `No se pudieron cambiar los datos: ${error}`;
    if (cut && rows.length) return 'Se cargaron estos:';
    if (cut) return cut === 'move' ? 'Lo que faltaba pasó al pedido siguiente.' : 'No se cargó ninguno.';
    if (!rows.length) return 'No había nada que cambiar.';

    return rows.some((r) => r.state === 'done') ? 'Listo:' : 'No se pudo:';
  }
  if (kind === 'saved') return ended ? `${READY}, con los datos que tenía:` : `${UP}. Vuelven los datos que tenía:`;
  if (!ended) return rows.length ? `${UP}, con los datos base. Estos llegan mientras tanto:` : `${UP}, con los datos base.`;
  if (error) return `${READY}, con los datos base. Los demás no se pudieron preparar: ${error}`;
  if (rows.length) return `${READY}, con estos datos:`;
  if (cut) return `${READY}, con los datos base.`;
  if (load.base.length) return [`${READY}. Se prueba con los datos base:`, '', ...load.base.map((line) => `- ${line}`)].join('\n');

  return `${READY}. Se prueba con los datos base: el pull request no pide otros.`;
}

interface Place {
  db: Db;
  repo: string;
  pr: number;
  // Its conversation, when whoever asked knows it.
  conversation?: string;
}

const conversationFor = ({ db, repo, pr, conversation }: Place): Promise<Conversation | null> =>
  conversation ? getConversation(db, conversation) : findConversation(db, { kind: 'change', item: `${repo}#${pr}`, related: [] });

export class DataTalk {
  private writing: Promise<void> | null = null;
  private again = false;

  private constructor(
    private place: Place,
    private conversation: Conversation,
    private n: number,
    private kind: DataKind,
    readonly load: DataLoad,
    // One that's tried again keeps what it said.
    private said: string | null = null,
  ) {}

  // Null when there's nowhere to say it.
  static async open(place: Place, kind: 'start' | 'adjust', load: DataLoad): Promise<DataTalk | null> {
    try {
      const conversation = await conversationFor(place);
      if (!conversation) return null;

      const talk = new DataTalk(place, conversation, 0, kind, load);
      const { n } = await addMessage(place.db, conversation, { kind: 'ronin', text: talk.text(), status: 'working', event: talk.event() });
      talk.n = n;
      load.onChange(() => talk.write());
      // What changed while it was being opened.
      talk.write();

      return talk;
    } catch (error) {
      log.error(`preview pull request #${place.pr}: no se pudo decir cómo van sus datos`, error);

      return null;
    }
  }

  // The message of a row that failed, which is tried again.
  static async reopen(place: Place & { conversation: string }, rowId: string): Promise<{ talk: DataTalk; row: FailedRow } | null> {
    const conversation = await getConversation(place.db, place.conversation);
    const found = conversation && (await dataWithRow(place.db, conversation.id, rowId));
    const failed = found?.data.failed?.[rowId] as FailedPiece | undefined;
    if (!conversation || !found || !failed) return null;

    const { message, data } = found;
    const load = DataLoad.of(data.rows, (data.failed ?? {}) as Record<string, FailedPiece>);
    const talk = new DataTalk(place, conversation, message.n, data.kind, load, message.text);
    load.onChange(() => talk.write());

    return { talk, row: { ...failed, id: rowId } };
  }

  async end(data?: Ended): Promise<void> {
    this.load.onChange(null);
    // The last one says it all: another going at the same time could land after it.
    this.again = false;
    await this.writing;
    await this.put({ data });
  }

  // One write at a time; what changes meanwhile goes in the next.
  private write(): void {
    if (this.writing) {
      this.again = true;
      return;
    }

    this.writing = this.put().finally(() => {
      this.writing = null;
      if (!this.again) return;

      this.again = false;
      this.write();
    });
  }

  private async put(ended?: { data: Ended }): Promise<void> {
    try {
      await updateMessage(this.place.db, this.conversation, this.n, {
        text: this.text(ended),
        event: this.event(),
        ...(ended ? { status: 'done' as const } : {}),
      });
    } catch (error) {
      log.error(`preview pull request #${this.place.pr}: no se pudo decir cómo van sus datos`, error);
    }
  }

  private text(ended?: { data: Ended }): string {
    return this.said ?? loadText(this.kindNow(), this.load, ended);
  }

  private event() {
    const { repo, pr } = this.place;
    const { rows, failed } = this.load;
    const data: PreviewDataEvent = { repo, pr, kind: this.kindNow(), rows, at: new Date().toISOString(), ...(Object.keys(failed).length ? { failed } : {}) };

    return { code: PREVIEW_DATA, data };
  }

  private kindNow(): DataKind {
    return this.kind === 'start' && this.load.saved ? 'saved' : this.kind;
  }
}

// What the chat says to the load under way: stay with what's in, or leave
// the rest to what was just asked. Ends with what's returned.
export function heedChat({ repo, pr }: Pick<Place, 'repo' | 'pr'>, load: DataLoad): () => void {
  const target = dataTarget(repo, pr);

  return (
    eventHub()?.subscribe((event) => {
      if (event.type === PREVIEW_DATA_CONTROL && event.target === target) load.stop(event.what === 'move' ? 'move' : 'stop');
    }) ?? (() => {})
  );
}
