import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import { can } from '@domains/access/team.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { lineTextIn } from '@domains/review/findings/anchor.js';
import { commentOf, publishedIn, toPublish, type ToPublish } from '@domains/review/findings/publish.js';
import { listFindings, markPublished, reanchor } from '@domains/review/findings/store.js';
import { expirePersonFiles } from '@apps/api/dashboard/items/files.js';
import { expireItem } from '@apps/api/dashboard/items/freshness.js';
import { rereadGithub } from '@apps/api/dashboard/items/github-moved.js';
import { filesContext } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { named } from './card.js';
import { GONE, NO_PERMISSION } from './check.js';

// «Publica los hallazgos»: the ones still to resolve, on the change, as the
// person who asked. One review without a text, sent whole or not at all, with
// a comment on the line of each. What's already there doesn't go out again.

const PUBLISH = 'publish-findings';

export const isPublish = (row: Pick<ChatAction, 'action'>) => row.action === PUBLISH;

type Files = NonNullable<Awaited<ReturnType<typeof filesContext>>>;

interface Ready {
  ctx: Files;
  plan: ToPublish;
}

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

const askedIds = (row: Pick<ChatAction, 'input'>) => (Array.isArray(row.input.findings) ? new Set(row.input.findings as string[]) : undefined);

function nothingWhy({ stale, already }: ToPublish, some: boolean): string {
  if (!stale && !already) return some ? 'Esos hallazgos ya están resueltos, o no son de aquí.' : 'No hay hallazgos sin resolver.';

  const there = already ? (already === 1 ? 'el que hay ya está publicado' : `los ${already} que hay ya están publicados`) : '';
  const moved = stale ? `${many(stale, 'está desactualizado', 'están desactualizados')}: su línea cambió` : '';

  return `No hay hallazgos nuevos que publicar: ${[there, moved].filter(Boolean).join(', y ')}.`;
}

async function planOf(db: Db, row: ChatAction, person: Person): Promise<Ready | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };

  const ctx = await filesContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };

  const { headSha, files, threads, error } = ctx.files;
  if (!headSha || error) return { why: `No se pudo leer el diff: ${error ?? 'falta su último commit'}.` };

  const at = { repo: row.repo, pr: ctx.prNumber };
  await reanchor(db, { ...at, headSha, files });
  const there = publishedIn(threads.flatMap((t) => t.comments.map((c) => c.body)));
  const plan = toPublish(await listFindings(db, at.repo, at.pr), there, askedIds(row));

  return plan.send.length ? { ctx, plan } : { why: nothingWhy(plan, askedIds(row) !== undefined) };
}

// A person has one review at a time: theirs, not sent yet, is never sent nor touched from here.
async function unsentWhy(row: ChatAction, person: Person, prNumber: number): Promise<string | null> {
  const repo = await codeOf(row.repo);
  const as = await personIdentity(person.session.login, repo);
  const pending = await repo.code.pendingReviews?.pendingReview(repo.change(prNumber), as);
  if (!pending) return null;

  const n = pending.threads.reduce((sum, t) => sum + t.comments.length, 0);

  return `Hay una revisión tuya sin enviar${n ? `, con ${many(n, 'comentario', 'comentarios')}` : ''}, y solo puede haber una por persona. Termínala o descártala en Archivos, y vuelve a pedirlo.`;
}

// What will go out, or why nothing does.
export async function publishCard(db: Db, row: ChatAction, person: Person): Promise<{ card: ChatActionCard } | { why: string }> {
  const ready = await planOf(db, row, person);
  if ('why' in ready) return ready;

  const { ctx, plan } = ready;
  const unsent = await unsentWhy(row, person, ctx.prNumber);
  if (unsent) return { why: unsent };

  const words = (await repoVocabularies(db, [row.repo]))[row.repo];
  const stale =
    plan.stale === 1 ? '1 hallazgo desactualizado no se publica: su línea cambió.' : `${plan.stale} hallazgos desactualizados no se publican: su línea cambió.`;

  return {
    card: {
      title: `Publicar ${many(plan.send.length, 'hallazgo', 'hallazgos')} en ${named(words.change, ctx.prNumber)}`,
      button: 'Publicar',
      findings: plan.send.map((f) => ({ id: f.id, kind: f.kind, title: f.title, path: f.path, line: f.lineFrom })),
      notes: [],
      ...(plan.stale ? { warnings: [stale] } : {}),
    },
  };
}

export async function runPublish(db: Db, row: ChatAction, person: Person): Promise<Record<string, unknown>> {
  const { login } = person.session;

  return db.transaction().execute(async (tx) => {
    // One at a time on a change: the second one finds what the first left there.
    await sql`select pg_advisory_xact_lock(hashtext(${`publish_findings ${row.item}`}))`.execute(tx);
    const ready = await planOf(tx, row, person);
    if ('why' in ready) throw new DomainError(ready.why, { status: 409 });

    const { ctx, plan } = ready;
    const lineText = lineTextIn(ctx.files.files);
    const repo = await codeOf(row.repo);
    const as = await personIdentity(login, repo);

    try {
      const sent = await repo.code.review(
        repo.change(ctx.prNumber),
        { verdict: 'comment', body: '', commitSha: ctx.files.headSha, comments: plan.send.map((f) => commentOf(f, lineText)) },
        as,
      );
      await markPublished(tx, { repo: row.repo, pr: ctx.prNumber, ids: plan.send.map((f) => f.id), by: login, url: sent.url ?? null });
      const rest = plan.already ? (plan.already === 1 ? ' El otro ya estaba publicado.' : ` Los otros ${plan.already} ya estaban publicados.`) : '';

      return { published: plan.send.length, said: `Publicado por ${login} en una sola revisión.${rest}`, ...(sent.url ? { url: sent.url } : {}) };
    } finally {
      // Also when it failed: it may have got there without the answer coming back, and the next try has to see it.
      expireItem(row.repo, [ctx.prNumber]);
      expirePersonFiles(login, row.repo, ctx.prNumber);
      rereadGithub(row.repo, [ctx.prNumber]);
    }
  });
}
