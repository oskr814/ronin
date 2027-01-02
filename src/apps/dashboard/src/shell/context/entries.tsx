import { Suspense, type ReactNode } from 'react';
import type { ChatBlockView, ChatMessageView, ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { chatLiveKey } from '@apps/dashboard/src/lib/chat/events.js';
import { editSent, isHeld } from '@apps/dashboard/src/lib/chat/held.js';
import { retryData } from '@apps/dashboard/src/lib/chat/api.js';
import { Glyph } from '@ui/components/Glyph.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { useLiveText } from '@apps/dashboard/src/lib/spec-live.js';
import { asMessage, waitNote, type ThreadEntry } from '@ui/components/conversation/entries.js';
import { MessageView, type ThreadParts } from '@ui/components/conversation/Thread.js';
import type { Message } from '@ui/components/conversation/types.js';
import { lazyNamed } from '../lazy.js';
import { ActionCard } from './ActionCard.js';
import { AnswerText } from './AnswerText.js';
import { BlockNotice } from './BlockNotice.js';
import { AnswerMarks, findingState, FindingsLeft, type useChatFindings } from './Findings.js';
import { FailedText, PreviewFailed } from './PreviewFailed.js';
import { RefChips } from './RefChips.js';
import { gather } from './together.js';

const ProposedIssues = lazyNamed(() => import('./ProposedIssues.js'), 'ProposedIssues');
const TogetherCard = lazyNamed(() => import('./TogetherCard.js'), 'TogetherCard');

// How each thing of the chat is drawn: a message with what it points at and
// what it carries, a card of ronin's, the block of the work. The same for the
// ones of a part that closed, unfolded (ChatParts.tsx).

export type Entry = ThreadEntry<ChatMessageView, ChatActionView, ChatBlockView>;

interface TogetherEntry {
  kind: 'together';
  cards: ChatActionView[];
}

const sameMessage = (a: ChatActionView, b: ChatActionView) => a.after === b.after && a.conversation === b.conversation;

// The cards one message left in a row, those on several items as one (#1673).
export function grouped(entries: Entry[]): Array<Entry | TogetherEntry> {
  const out: Array<Entry | TogetherEntry> = [];
  let run: ChatActionView[] = [];
  const close = () => {
    for (const cards of gather(run)) out.push(cards.length > 1 ? { kind: 'together', cards } : { kind: 'card', card: cards[0]! });
    run = [];
  };

  for (const entry of entries) {
    if (entry.kind !== 'card' || (run.length && !sameMessage(run[0]!, entry.card))) close();
    if (entry.kind === 'card') run.push(entry.card);
    else out.push(entry);
  }
  close();

  return out;
}

export function drawing({
  item,
  view,
  messages,
  me,
  repo,
  fx,
}: {
  item: string | null;
  view: ChatView;
  messages: ChatMessageView[];
  me: string;
  repo: string;
  fx: ReturnType<typeof useChatFindings>;
}): (entry: Entry | TogetherEntry) => ReactNode {
  const { thread } = view;
  const by = new Map(messages.map((m) => [m.id, m]));
  const conversationOf = (m: Message) => by.get(m.id)?.conversation ?? view.id;
  // What a message of another part points at is on that part's page.
  const itemOf = (m: Message) => {
    const part = by.get(m.id)?.part;

    return !thread || part === undefined || part === thread.here ? item : (thread.parts.find((p) => p.key === part)?.page ?? item);
  };

  const parts: ThreadParts = {
    when,
    above: (m) => <RefChips refs={by.get(m.id)?.refs ?? []} item={itemOf(m)} findingState={(id) => findingState(fx.findings.get(id))} />,
    text: (m) => {
      const { preview, findings, marks } = by.get(m.id) ?? {};
      // A preview that didn't come up (#1082): its log and Volver a intentar under it.
      if (preview) return <FailedText text={m.text} preview={preview} />;

      // The files it names, of this page's pull request only: those of another part aren't here.
      const text = m.text ? <AnswerText text={m.text} repo={repo} item={itemOf(m)} files={m.fromAgent && itemOf(m) === item} /> : null;
      // An analysis asked here ended (#1149): how many findings it left, a chip to each.
      if (findings) return <FindingsLeft data={findings} item={itemOf(m)} text={text} />;

      // An answer that marked the code (#1149, part 5).
      return marks ? (
        <AnswerMarks item={itemOf(m)} conversation={conversationOf(m)} answerTo={marks.answerTo} marks={marks.marks} active={fx.answer} text={text} />
      ) : (
        text
      );
    },
    below: (m) => {
      const said = by.get(m.id);
      const conversation = conversationOf(m);

      return said?.preview && conversation ? <PreviewFailed preview={said.preview} item={item} conversation={conversation} n={said.n} /> : null;
    },
    useLive: (m) => useLiveText(chatLiveKey(conversationOf(m) ?? ''), by.get(m.id)?.n ?? 0, m.text),
    place: (where) =>
      view.previewDoor &&
      where.path && (
        <a href={`${view.previewDoor}?page=${encodeURIComponent(where.path)}`} target="_blank" rel="noopener">
          {where.label} <Glyph name="out" />
        </a>
      ),
    onRetryData: (m, id) => void retryData(conversationOf(m) ?? '', id),
    note: waitNote,
    action: (m) =>
      isHeld(item, { id: m.id, n: by.get(m.id)?.n ?? 0 }, conversationOf(m)) ? (
        <button type="button" className="link edit-sent" title="Volver a la caja antes de que se lea (Esc)" onClick={() => void editSent(item)}>
          Editar
        </button>
      ) : null,
  };

  return function draw(entry) {
    // Where the brief of a day starts (#961).
    if (entry.kind === 'message' && entry.m.brief)
      return (
        <div key={entry.m.id} className="chat-mark">
          {entry.m.brief.urgent && <Dot cls="crit" />}
          <b>
            {entry.m.brief.urgent ? 'Aviso urgente' : (entry.m.brief.task?.title ?? 'Resumen')} · {when(entry.m.at)}
          </b>
        </div>
      );
    if (entry.kind === 'message') return <MessageView key={entry.m.id} m={asMessage(entry.m, me)} parts={parts} />;
    if (entry.kind === 'together')
      return (
        <Suspense key={`card-${entry.cards[0]!.id}`} fallback={null}>
          <TogetherCard cards={entry.cards} item={item} me={me} repo={repo} />
        </Suspense>
      );
    if (entry.kind === 'card' && entry.card.proposals)
      return (
        <Suspense key={`card-${entry.card.id}`} fallback={null}>
          <ProposedIssues card={entry.card} me={me} />
        </Suspense>
      );
    if (entry.kind === 'card') return <ActionCard key={`card-${entry.card.id}`} card={entry.card} item={item} me={me} repo={repo} />;

    return <BlockNotice key="blocked" block={entry.block} />;
  };
}
