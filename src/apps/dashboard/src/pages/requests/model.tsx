import type { RequestDetail, RequestRow } from '@apps/dashboard/src/api.js';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { githubWebUrl } from '@apps/dashboard/src/lib/github-web.js';

// What the list and a request's page share: the states and who it waits on, written as the portal's people and the
// team read them.

export type Detail = RequestDetail;
export type Row = RequestRow;
export type Message = Detail['messages'][number];
export type Entry = Detail['activity']['entries'][number];
export type RequestEvent = Detail['activity']['untimed'][number];
export type Reproduction = NonNullable<Detail['bug']>['reproductions'][number];

// Read again every ten seconds, as the tablero did (PEDIDO_EVERY_MS).
export const EVERY_MS = 10_000;

export const STATUS: Record<string, [string, string]> = {
  thinking: ['run', 'Leyendo…'],
  asking: ['warn', 'Espera a la persona'],
  answered: ['idle', 'Respondido'],
  interviewing: ['warn', 'Espera sus respuestas'],
  confirming: ['warn', 'Espera que confirme'],
  minor: ['run', 'Armando el prototipo'],
  proposed: ['warn', 'Espera que apruebe'],
  'awaiting-dev': ['warn', 'Decidir si se hace'],
  approved: ['run', 'Aprobado'],
  reproducing: ['run', 'Reproduciendo el error'],
  fixing: ['run', 'En corrección'],
  done: ['ok', 'Listo'],
  resolved: ['ok', 'Resuelto por el equipo'],
  declined: ['idle', 'No se hará'],
  cancelled: ['idle', 'Cancelado'],
  big: ['warn', 'En el equipo'],
};
export const CLOSED = ['done', 'resolved', 'declined', 'cancelled'];
// A reported error's tries at reproducing it (#137), and how many it gets.
export const REPRODUCTIONS = 2;

export { ICON } from '@apps/dashboard/src/lib/icons.js';

export const imagePath = (n: number, file: string) => `/api/requests/${n}/img/${encodeURIComponent(file)}`;
export const firstName = (name: string | null | undefined) => String(name ?? '').split(' ')[0];
export { repoShort } from '@apps/dashboard/src/lib/format.js';
const safeRepo = (repo: string) => /^[\w.-]+\/[\w.-]+$/.test(repo);
export const issueUrl = (repo: string, number: number) => (safeRepo(repo) ? githubWebUrl(`${repo}/issues/${number}`) : null);
export const prUrl = (repo: string, number: number) => (safeRepo(repo) ? githubWebUrl(`${repo}/pull/${number}`) : null);

// The title of what was agreed: a summary shown to be confirmed, and that wasn't, says so.
export const agreedTitle = (d: Detail): string =>
  `Lo acordado con ${firstName(d.person)}${d.messages.some((m) => m.understood) && !d.interview?.confirmed && !d.interview?.understood ? ' (sin confirmar)' : ''}`;

// `mine`: the one looking at it can decide it (#406).
export function waitsLabel(p: Row, w: Words, mine = false): string {
  const who = firstName(p.person);
  if (p.personReplied) return `${who} respondió: leerlo`;
  switch (p.waitsOn) {
    case 'person':
      return p.status === 'proposed'
        ? `${who}: aprobar o ajustar`
        : p.status === 'interviewing'
          ? `${who}: responder las preguntas`
          : p.status === 'confirming'
            ? `${who}: confirmar el resumen`
            : `${who}: responder`;
    case 'ronin':
      return p.running
        ? 'En curso'
        : p.status === 'approved' && (p.issue || p.work)
          ? `En curso: el cambio en ${p.issue ? `#${p.issue}` : p.work!.key}`
          : p.status === 'fixing' && (p.issue || p.work)
            ? `En curso: el arreglo en ${p.issue ? `#${p.issue}` : p.work!.key}`
            : p.status === 'minor'
              ? 'En cola: el prototipo'
              : p.status === 'reproducing'
                ? 'En cola: reproducirlo'
                : p.status === 'thinking'
                  ? 'En cola: leerlo'
                  : 'En cola: abrir el issue';
    case 'team':
      return p.status === 'awaiting-dev'
        ? mine
          ? 'Tú: aprobar o no hacerlo'
          : 'Un dev: decidir si se hace'
        : p.pr
          ? `Un dev: aprobar ${w.change.the} ${w.change.ref(p.pr)}`
          : `El equipo: ${p.issue ? `#${p.issue}` : (p.work?.key ?? 'su issue')}`;
    default:
      return CLOSED.includes(p.status) ? 'Cerrado' : 'Nadie';
  }
}

// The team wrote to the person last: a state of its own on a big one, the
// team's; on the others, next to the one they're in.
export function StatusChip({
  p,
}: {
  p: { repo: string; status: string; turn: boolean; pr?: number | null; bug?: unknown; teamWrote?: { by: string } | null };
}) {
  const w = useWords()(p.repo);
  const [tone, label] = STATUS[p.status] ?? ['idle', p.status];
  // Amber is only what's theirs to do: what waits for somebody else is gray.
  const cls = p.turn ? 'warn' : tone === 'warn' ? 'idle' : tone;
  const wrote = p.teamWrote ? (
    <span className="chip idle" title={p.teamWrote.by ? `Le escribió ${p.teamWrote.by}` : undefined}>
      Respondido por el equipo
    </span>
  ) : null;
  if (wrote && p.status === 'big') return wrote;
  return (
    <>
      {
        <span className={`chip ${cls}`}>
          {p.status === 'approved' && p.pr
            ? `Aprobado · en ${w.change.a}`
            : p.status === 'fixing' && p.pr
              ? `En corrección · en ${w.change.a}`
              : p.status === 'awaiting-dev' && p.bug
                ? 'Decidir el arreglo'
                : label}
        </span>
      }
      {wrote}
    </>
  );
}

export const BugTag = ({ p }: { p: { bug: unknown } }) => (p.bug ? <span className="pd-tag">Reporte de error</span> : null);
// A prioritario still open (#430): it goes first.
export const PriorityTag = ({ p }: { p: { priority: unknown } }) => (p.priority ? <span className="pd-tag prio">Prioritario</span> : null);

// Why it can't wait, as the person chose it; a deadline, with its date.
const IMPACT: Record<string, string> = { blocks: 'Detiene el trabajo', customers: 'Afecta a clientes', deadline: 'Tiene fecha límite' };
export function impactLine(p: { impact: string; deadline?: string }): string {
  if (p.impact !== 'deadline' || !p.deadline) return IMPACT[p.impact] ?? p.impact;
  const [y, m, d] = p.deadline.split('-');
  return `${IMPACT.deadline}: ${d}/${m}/${y}`;
}

// Searching: its number (P-12 or 12), its title, who asked, its app,
// its issue and its PR. Every word has to be there, in any order.
export function matchesRequest(p: Row, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [
    `p-${p.number}`,
    p.title,
    p.person,
    p.appName,
    repoShort(p.repo),
    p.issue ? `#${p.issue}` : '',
    p.work?.key ?? '',
    p.pr ? `#${p.pr} ${p.pr}` : '',
  ]
    .join(' ')
    .toLowerCase();

  return words.every((w) => {
    // P-12, only the request; #12, its issue or PR; 12, any of them.
    const num = /^(p-|#)?(\d+)$/.exec(w);
    if (num) {
      const n = Number(num[2]);
      const request = p.number === n;
      const linked = p.issue === n || p.pr === n;
      return num[1] === 'p-' ? request : num[1] === '#' ? linked : request || linked;
    }

    return text.includes(w);
  });
}
