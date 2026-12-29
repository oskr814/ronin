import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { sees } from '@domains/access/access.js';
import { visibleRepos } from '@domains/access/visible.js';
import { projectById } from '@domains/model/projects/store.js';
import { approvedFiles, approvedSpecsOf } from '@domains/spec/approve.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { projectPage } from '@apps/api/dashboard/projects/page.js';

// A project's page (#954), read from the chat: what it says, how each of
// its issues goes, and the approved spec it was made for (#1141), whose
// files only ronin has. As last read from its tracker, which is what the
// page shows. Only of a repository who wrote the message sees. Nothing here writes.

type Read = { result: Record<string, unknown> } | { why: string };

const MAX_BODY = 12_000;
// Of all its specs together.
const MAX_SPECS = 60_000;

// tone: keep, an answer to the agent.
export const PROJECT_NOT_SEEN = 'Ese proyecto no existe, o quien te escribió no lo ve en ronin.';

const cropped = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n[…recortado]` : text);

// The approved specs of `items`, with their text. One that can't be read is
// said, and the rest of the project is read all the same.
async function specsOf(person: Person, items: string[]) {
  let left = MAX_SPECS;
  const specs: Array<Record<string, unknown>> = [];
  for (const session of (await approvedSpecsOf(getDb(), items)).filter((s) => sees(person.access, s.repo))) {
    const head = { issue: session.issueKey, repo: session.repo };
    try {
      // The spec first: what's cropped is what follows it.
      const inOrder = (await approvedFiles(session)).sort((a, b) => Number(b.path === 'spec.md') - Number(a.path === 'spec.md'));
      const files = inOrder.map((f) => {
        const content = cropped(f.content, left);
        left = Math.max(0, left - f.content.length);

        return { path: f.path, content };
      });
      specs.push({ ...head, files });
    } catch (error) {
      log.error(`chat: no se pudo leer el spec aprobado de ${session.issueKey}`, error);
      // tone: keep, an answer to the agent.
      specs.push({ ...head, error: 'No se pudo leer el texto de este spec.' });
    }
  }

  return specs;
}

export async function readProject(person: Person, id: string): Promise<Read> {
  const db = getDb();
  const project = await projectById(db, id);
  if (!project || !sees(person.access, project.repo)) return { why: PROJECT_NOT_SEEN };
  const entry = (await visibleRepos(person.access)).find((r) => r.productRepo === project.repo);
  const page = await projectPage(db, { ...project, followed: false }, entry);
  if (!page) return { why: PROJECT_NOT_SEEN };

  // Linear moves the spec's issue into its project; elsewhere the project can be that issue itself.
  const own = project.key === null ? [] : [project.key, `${page.workspace}/${project.key}`];

  return {
    result: {
      project: id,
      link: `/proyectos/${id}`,
      repo: page.repo,
      tracker: page.tracker,
      kind: page.term.one,
      key: page.key,
      title: page.title,
      state: page.state,
      url: page.url,
      body: cropped(page.body, MAX_BODY),
      readAt: page.readAt,
      specs: await specsOf(person, [...page.specs.map((s) => s.item), ...page.issues.map((i) => i.item), ...own]),
      issues: page.issues.map((i) => ({
        key: i.key,
        title: i.title,
        state: i.state,
        done: i.done,
        url: i.url,
        assignee: i.assignee,
        delegated: i.delegated,
        now: i.now,
        ...(i.repo ? { repo: i.repo } : {}),
        ...(i.waits.length ? { waitsFor: i.waits.map((w) => ({ key: w.key, why: w.why })) } : {}),
        ...(i.changes.length ? { changes: i.changes.map((c) => ({ number: c.number, state: c.state, url: c.url })) } : {}),
      })),
    },
  };
}
