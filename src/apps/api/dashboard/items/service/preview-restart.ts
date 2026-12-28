import { createCommand } from '@platform/commands/store.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { launchPreviewWorker, readPreviewOf } from '@domains/previews/preview.js';
import type { Person } from './acts.js';
import { previewOfItem } from './preview-vars.js';

// The services of a PR's preview that went down, started again from its
// panel (#1564). Asked twice, the second joins the first.
export async function restartPreviewFor(person: Person, id: string): Promise<{ command: string }> {
  const { entry, pr } = await previewOfItem(person, id, 'Solo se reinicia la preview de un pull request abierto.');
  const repo = entry.productRepo;
  const login = person.session.login;

  return withActiveRepo(entry, async () => {
    if ((await readPreviewOf(pr))?.status !== 'up') throw new DomainError('La preview no está arriba.', { status: 409 });

    const { command, existing } = await createCommand(getDb(), {
      repo,
      number: pr,
      kind: 'preview-restart',
      requestedBy: login,
      dedupeKey: `preview-restart:${repo}#${pr}`,
    });
    if (!existing) {
      launchPreviewWorker({ repo, prNumber: pr, action: 'restart', command: command.id });
      log.info(`tablero: ${login} reinicia los servicios caídos de la preview de ${repo}#${pr} (comando ${command.id})`);
    }

    return { command: command.id };
  });
}
