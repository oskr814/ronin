import { useEffect, useRef, type RefObject } from 'react';
import { chatKey, markRead, type ChatMessageView, type ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import { queryClient, refresh, S } from '../state.js';
import { atEnd } from '@ui/components/conversation/follow.js';

// How far the person can have read in each conversation of the chat (a
// spec's has several, #1209): up to an answer still being written, which is
// new when it ends, as the server counts it (markRead). Counting it, the
// conversation would be read up to it before it ends, and its end would
// never be marked.
export function readUpTo(messages: ChatMessageView[], id: string | null): Map<string, number> {
  const last = new Map<string, number>();
  const writing = new Set<string>();
  for (const m of messages) {
    const conversation = m.conversation ?? id;
    if (m.n <= 0 || conversation === null || writing.has(conversation)) continue;

    if (m.fromAgent && m.status === 'working') writing.add(conversation);
    else last.set(conversation, Math.max(m.n, last.get(conversation) ?? 0));
  }

  return last;
}

// The sidebar says an answer is new until it's read: now, not on its next read.
function answerRead() {
  if (S.snap?.items.some((i) => i.news?.kind === 'reply')) void refresh();
}

// Seeing the last message, the server learns how far the person read: once per new message.
export function useReadMark(
  item: string | null,
  view: ChatView,
  shown: boolean,
  scroller: RefObject<HTMLDivElement | null>,
  thread: RefObject<HTMLDivElement | null>,
) {
  const sent = useRef(new Map<string, number>());
  const { id: own, messages, unread } = view;
  useEffect(() => {
    const el = scroller.current;
    const marks = [...readUpTo(messages, own)];
    if (!marks.length || !el) return;
    // What was read before it opened isn't news.
    if (!unread) for (const [id, n] of marks) if (!sent.current.has(id)) sent.current.set(id, n);

    const check = () => {
      const news = marks.filter(([id, n]) => (sent.current.get(id) ?? 0) < n);
      // In a tab out of sight nobody reads it: once it's back.
      if (document.hidden || !shown || !news.length || !thread.current || !atEnd(el, thread.current)) return;

      for (const [id, n] of news) {
        sent.current.set(id, n);
        markRead(id, n).then(answerRead, () => sent.current.delete(id));
      }
      queryClient.setQueryData<ChatView>(chatKey(item), (c) => (c && c.id === own ? { ...c, unread: false } : c));
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    document.addEventListener('visibilitychange', check);

    return () => {
      el.removeEventListener('scroll', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [item, own, unread, messages, shown, scroller, thread]);
}
