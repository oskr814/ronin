import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { can } from '@domains/access/team.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { addRules, MAX_RULES, removeRules, rulesOf } from '@domains/chat/brief/following.js';
import { startMails } from '@domains/chat/brief/mails.js';
import { DEFAULT_AT, getBrief, saveBrief, type Brief, type BriefPatch } from '@domains/chat/brief/store.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { workspaceIdOf, workspaceRepos } from '@apps/api/dashboard/chat/workspace.js';
import { mailOf } from './mail.js';

// The person's own brief, adjusted from the chat (#961): what they don't want
// told, its hour, and whether it comes. Done at once, with a card that leads
// to Seguimiento, where each thing can be taken back.

export const ADJUST = 'brief-adjust';

export const isAdjust = (row: Pick<ChatAction, 'action'>) => row.action === ADJUST;

interface Asked extends BriefPatch {
  add?: string[];
  remove?: string[];
}

// tone: keep, an answer to the agent.
const NOT_THEIRS = 'quien te escribió no tiene un resumen que ajustar: hace falta poder actuar en un repositorio del workspace';

export const NO_MAIL = 'No hay un correo adonde mandarlo.';

// What changes of a brief, whoever asks: turned on by email, only what comes from now on.
export async function changeBrief(db: Db, workspaceId: string, login: string, patch: BriefPatch, now = new Date()): Promise<Brief> {
  const had = await getBrief(db, workspaceId, login);
  const saved = await saveBrief(db, workspaceId, login, patch, now, config.timezone);
  if (patch.mail && !had?.mail) await startMails(db, saved);

  return saved;
}

const says = (patch: BriefPatch, { at }: Pick<Brief, 'at'>): string[] => [
  ...(patch.enabled === true ? [`Resumen activado, a las ${at}`] : patch.at !== undefined ? [`A las ${at}`] : []),
  ...(patch.enabled === false ? ['Resumen desactivado'] : []),
  ...(patch.urgent !== undefined ? [patch.urgent ? 'Con avisos urgentes' : 'Sin avisos urgentes'] : []),
  ...(patch.mail !== undefined ? [patch.mail ? 'También por correo' : 'Sin correo'] : []),
];

export async function runAdjust(
  db: Db,
  row: ChatAction,
  person: Person,
): Promise<{ card?: ChatActionCard; result: Record<string, unknown> } | { why: string }> {
  if (!isWorkspaceItem(row.item)) return { why: NOT_THEIRS };
  const workspace = workspaceIdOf(row.item);
  const { login } = person.session;
  const may = (await workspaceRepos(db, workspace, person.access)).some((entry) => can(person.access, entry.productRepo, 'acciones'));
  if (!may) return { why: NOT_THEIRS };

  const { add = [], remove = [], ...patch } = row.input as Asked;
  const rules = await rulesOf(db, workspace, login);
  const gone = rules.filter((rule) => remove.includes(rule.id));
  const fresh = add.filter((text) => !rules.some((rule) => rule.text.toLowerCase() === text.toLowerCase()));
  // tone: keep, answers to the agent.
  if (gone.length < new Set(remove).size)
    return { why: `ese id no es de uno de sus ajustes. Hay: ${rules.map((r) => `${r.id} (${r.text})`).join('; ') || 'ninguno'}` };
  if (rules.length - gone.length + fresh.length > MAX_RULES) return { why: `son más de ${MAX_RULES} ajustes: junta o quita alguno` };
  if (patch.mail && !(await mailOf(login))) return { why: NO_MAIL };

  await removeRules(
    db,
    workspace,
    login,
    gone.map((rule) => rule.id),
  );
  await addRules(db, workspace, login, fresh);
  const brief = Object.keys(patch).length ? await changeBrief(db, workspace, login, patch) : await getBrief(db, workspace, login);

  const lines = [...fresh, ...gone.map((rule) => `Ya no: ${rule.text}`), ...says(patch, { at: brief?.at ?? DEFAULT_AT })];
  const value = lines.length > 1 ? lines.map((line) => `- ${line}`).join('\n') : (lines[0] ?? '');

  return {
    ...(value ? { card: { title: 'Ajustar tu resumen', button: 'Guardar', text: { label: '', value }, notes: [] } } : {}),
    result: {
      enabled: brief?.enabled ?? false,
      at: brief?.at ?? DEFAULT_AT,
      urgent: brief?.urgent ?? true,
      mail: brief?.mail ?? false,
      rules: (await rulesOf(db, workspace, login)).map(({ id, text }) => ({ id, text })),
      // tone: keep, an answer to the agent.
      ...(brief?.enabled ? {} : { note: 'su resumen está apagado: lo guardado vale para cuando lo active' }),
    },
  };
}
