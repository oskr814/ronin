import type { ReviewAssignment } from '@platform/agents/repo-context.js';
import { DEFAULT_REVIEWS, reviewAssignment } from '@platform/config/repo-reviewers.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { SettingsError } from './settings.js';

// Who reviews what the agent opens in a repo (domains/review/assign.ts), as
// an admin leaves it in its page: the team, how many reviews each one may
// have waiting, and who is left out. Without a team, nobody is asked.

const OFF = 'nadie';

const label = (r: ReviewAssignment | undefined) =>
  r ? [`${r.team}, hasta ${r.max}`, ...(r.exclude.length ? [`sin ${r.exclude.join(', ')}`] : [])].join(', ') : OFF;

export function applyReviewersChange(
  raw: Record<string, unknown>,
  body: Record<string, unknown>,
  changes: Array<{ what: string; from: string; to: string }>,
): void {
  if (body.reviewers === undefined) return;

  const before = raw.reviewers as ReviewAssignment | undefined;
  const next = body.reviewers === null ? undefined : reviewAssignment(body.reviewers);
  if (next === null) throw new SettingsError('Para asignar quién revisa hace falta el equipo, el máximo de reviews (de 1 a 20) y a quién dejar fuera.');

  if (next) raw.reviewers = next;
  else delete raw.reviewers;
  if (label(before) !== label(next)) changes.push({ what: 'quién revisa', from: label(before), to: label(next) });
}

// The change with its team as it's kept, once it could be read: a team that
// can't be would leave every pull request without a reviewer, silently.
export async function withTeamRead(repo: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!body.reviewers || typeof body.reviewers !== 'object') return body;

  const given = body.reviewers as Record<string, unknown>;
  const [owner] = repo.split('/');
  const parts = String(given.team ?? '')
    .trim()
    .replace(/^@/, '')
    .toLowerCase()
    .split('/');
  if (parts.length === 2 && parts[0] !== owner!.toLowerCase()) throw new SettingsError(`El equipo tiene que ser de ${owner}, la organización del repositorio.`);

  const reviewers = reviewAssignment({ max: DEFAULT_REVIEWS, exclude: [], ...given, team: parts.at(-1) });
  if (!reviewers) return { ...body, reviewers: given };

  const { code, project } = await codeOf(repo);
  if (!code.teamMembers) throw new SettingsError('La integración de este repositorio no tiene equipos.');

  try {
    const people = await code.teamMembers(project, reviewers.team);
    if (!people.length) throw new SettingsError(`El equipo ${reviewers.team} no tiene a nadie.`);
  } catch (error) {
    if (!isIntegrationError(error, 'not_found') && !isIntegrationError(error, 'forbidden')) throw error;

    throw new SettingsError(
      `No se puede leer el equipo ${reviewers.team}: no existe en ${owner}, o a la conexión le falta el permiso de leer los miembros de la organización.`,
    );
  }

  return { ...body, reviewers };
}
