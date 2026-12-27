import { useRepoColor, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { FollowButton, requestFollowId } from '@apps/dashboard/src/lib/follows.js';
import { ago, useNow } from '@ui/time.js';
import { BugTag, PriorityTag, repoShort, StatusChip, type Detail } from '@apps/dashboard/src/pages/requests/model.js';

// What the team's page says over the title: where the request is, and following it.
export function Crumb({ d }: { d: Detail }) {
  const shell = useShell();
  const repoColor = useRepoColor();

  return (
    <>
      <button className="link" onClick={() => shell.openRequests()}>
        Pedidos
      </button>{' '}
      / <i style={{ background: repoColor(d.repo) }} />
      {repoShort(d.repo)} · {d.appName}
      <FollowButton entry={{ item: requestFollowId(d.number), kind: 'request', repo: d.repo, title: d.title }} />
    </>
  );
}

// And under it: its state, who asked, and its issue and PR.
export function State({ d }: { d: Detail }) {
  const shell = useShell();
  const w = useWords()(d.repo);
  const now = useNow();

  return (
    <>
      <StatusChip p={d} />
      <PriorityTag p={d} />
      <BugTag p={d} />
      {d.deployed && (
        <span className="chip ok" title={when(d.deployed.at)}>
          en la aplicación desde {d.deployed.tag}
        </span>
      )}
      <span>{d.person}</span>
      <span className="m">abierto {ago(d.createdAt, now)}</span>
      {d.issue && (
        <button className="link" onClick={() => shell.openItem(`${d.repo}#${d.issue!.number}`)}>
          #{d.issue.number}
        </button>
      )}
      {d.work &&
        (d.workItem ? (
          <button className="link" onClick={() => shell.openItem(d.workItem!)}>
            {d.work.key}
          </button>
        ) : (
          <a className="link" href={d.work.url} target="_blank" rel="noopener">
            {d.work.key}
          </a>
        ))}
      {d.pr && (
        <button className="link" onClick={() => shell.openItem(`${d.repo}#${d.pr}`)}>
          {capital(w.change.one)} {w.change.ref(d.pr)}
        </button>
      )}
    </>
  );
}
