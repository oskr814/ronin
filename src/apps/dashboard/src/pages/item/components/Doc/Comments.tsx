import type { ReactNode } from 'react';
import { Mark, type Icon as MarkIcon, type Tone } from '@apps/dashboard/src/lib/ReviewMark.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { Event, PersonNode, RequestEvent, When } from '@apps/dashboard/src/pages/item/Timeline.js';
import { useShellVersion } from '@apps/dashboard/src/shell/hooks.js';
import { pendingOn, type PendingWrite } from '@apps/dashboard/src/shell/pending.js';
import { Avatar, commandRun, type Doc } from '@apps/dashboard/src/pages/item/model.js';
import { inChat, litRef, refKey, type ChatRef } from '@apps/dashboard/src/lib/chat/refs.js';
import { canDo } from '@apps/dashboard/src/shell/state.js';
import { AddToChat } from '@apps/dashboard/src/shell/context/AddToChat.js';
import { SAID } from './review-card.js';
import { Clipped } from './Clipped.js';
import { conversation, type Entry } from './model.js';
import { ThreadEntry } from './ThreadEntry.js';
import type { Asked } from './useAsked.js';

function entryKey(e: Entry): string {
  if (e.kind === 'command') return `cmd:${e.cmd.id}`;
  if (e.kind === 'comment') return `c:${e.c.url}`;
  if (e.kind === 'review') return `r:${e.r.author}:${e.r.submittedAt}:${e.r.state}`;
  return `t:${e.t.url}`;
}

type SaidMark = { tone: Tone; icon: MarkIcon; text: string };

// As the card of the review says it of each reviewer (review-card.ts).
const COMMENTED: SaidMark = SAID.commented;
const REVIEW_SAID: Record<string, SaidMark> = {
  APPROVED: SAID.approved,
  CHANGES_REQUESTED: { ...SAID.changes, text: 'Solicitó cambios' },
  DISMISSED: { tone: 'idle', icon: 'commented', text: 'Review descartada' },
};

interface SaidProps {
  className: string;
  login: string;
  said: SaidMark;
  when: ReactNode;
  add: ReactNode;
  children: ReactNode;
}

// What a person said, on a card: who and what it was, and under it the text.
const Said = ({ className, login, said, when, add, children }: SaidProps) => (
  <article className={`ev said ${className}`}>
    <div className="ev-line">
      <Avatar login={login} />
      <b>{login || 'alguien'}</b>
      <span className="said-as">
        <Mark tone={said.tone} icon={said.icon} />
        {said.text}
      </span>
      {when}
      {add}
    </div>
    {children && <div className="ev-box">{children}</div>}
  </article>
);

function EntryView({ e, doc, repo, item, asked }: { e: Entry; doc: Doc; repo: string; item?: string; asked?: Asked }) {
  if (e.kind === 'command') {
    const run = commandRun(e.cmd, asked?.runs ?? []);
    return <RequestEvent c={e.cmd} repo={repo} item={item ?? ''} run={run} repeats={asked?.repeats.get(e.cmd.id)} />;
  }
  if (e.kind === 'comment') {
    const ref = chatable(doc, item, e.c.id) ? generalRef('comment', e.c.id, e.c.author, e.c.body, e.c.url) : null;

    return (
      <Said
        className={`comment${marked(item, ref)}`}
        login={e.c.author}
        said={COMMENTED}
        when={<When at={e.c.createdAt} url={e.c.url} />}
        add={ref && item && <AddToChat item={item} chatRef={ref} />}
      >
        <Clipped id={`c:${e.c.url}`} text={e.c.body} repo={repo} />
      </Said>
    );
  }
  if (e.kind === 'review') {
    const ref = e.r.body && chatable(doc, item, e.r.id) ? generalRef('review', e.r.id, e.r.author, e.r.body) : null;

    return (
      <Said
        className={`review${marked(item, ref)}`}
        login={e.r.author}
        said={REVIEW_SAID[e.r.state] ?? COMMENTED}
        when={<When at={e.r.submittedAt} url={doc.url} />}
        add={ref && item && <AddToChat item={item} chatRef={ref} />}
      >
        {e.r.body ? <Clipped id={`r:${e.r.author}:${e.r.submittedAt}`} text={e.r.body} repo={repo} /> : null}
      </Said>
    );
  }
  return <ThreadEntry t={e.t} repo={repo} />;
}

// A PR's general comment or review text, for the chat (#1080): one it can answer.
const chatable = (doc: Doc, item: string | undefined, id: string | undefined): id is string =>
  Boolean(item && id && doc.headRefName !== undefined && canDo(item.split('#')[0] ?? '', 'acciones'));

function generalRef(source: 'comment' | 'review', id: string, author: string, body: string, url?: string): ChatRef {
  return { kind: 'comment', source, id, author, ...(url ? { url } : {}), said: [{ author, body }] };
}

// Added to the chat: marked; its chip hovered: lit.
function marked(item: string | undefined, ref: ChatRef | null): string {
  if (!item || !ref) return '';

  const key = refKey(ref);

  return `${inChat(item, key) ? ' inctx' : ''}${litRef() === key ? ' flash' : ''}`;
}

// `asked`: what was asked of ronin on it, among the comments (#659); `item`
// opens a request's transcript or the item's history.
export function Comments({ doc, repo, asked, item }: { doc: Doc; ronin?: string; repo: string; asked?: Asked; item?: string }) {
  useShellVersion();
  const pending = pendingOn(repo, doc.number, doc.comments);
  return (
    <div className="comments timeline">
      {pending.map((w) => (
        <PendingEntry key={w.id} w={w} repo={repo} />
      ))}
      {conversation(doc, asked?.commands).map((e) => (
        <EntryView key={entryKey(e)} e={e} doc={doc} repo={repo} item={item} asked={asked} />
      ))}
    </div>
  );
}

// Something just written here that GitHub hasn't brought back yet (#368):
// on top of the conversation, said to be on its way until it's there.
function PendingEntry({ w, repo }: { w: PendingWrite; repo: string }) {
  return (
    <Event
      className="pending"
      node={<PersonNode login={w.author} />}
      line={
        <>
          <b>{w.author}</b> comentó
          {w.url && <When at={w.at} url={w.url} />}
          <span className="ev-state">{w.state === 'sent' ? 'publicado' : 'enviando…'}</span>
        </>
      }
    >
      <div className="ev-box">{w.body ? <Md text={w.body} repo={repo} /> : <p>{w.note}</p>}</div>
    </Event>
  );
}
