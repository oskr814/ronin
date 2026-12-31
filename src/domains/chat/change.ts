import type { TurnResult } from '@platform/integrations/contract/agent.js';
import type { ChatMessage, ChatMode } from './types.js';

// What a turn in Cambiar (#1079) needs besides the agent: the branch's
// workshop, held while the turn runs, and the commit it leaves. The same
// rules as a change asked of the PR's companion (domains/review/companion):
// one person at a time has unsent changes, one commit per turn, nothing
// pushed. change-ops.ts is the real one; a test stands in for it.

export interface ChangeOps {
  // Why `login` can't change the branch now (someone else's unsent changes,
  // some set apart, no open change); null when they can.
  refused(login: string): Promise<string | null>;
  // `fn` holding the workshop, brought up to date first: false, without
  // running it, when something else holds it.
  hold(fn: () => Promise<void>): Promise<boolean>;
  // What holds it, as the conversation says it while it waits.
  holder(): Promise<string>;
  // How the agent writes the subject of its commit: like the branch's.
  subjectRule(): Promise<string>;
  // The change of one answer, from its start.
  begin(asked: { login: string; n: number; request: string }): Promise<ChangeWork>;
}

export interface ChangeWork {
  // Each file the agent writes.
  onEdit(path: string): void;
  // The commit of what it wrote, with the agent asked again through `ask`
  // (the hooks' refusals, what its commands changed): the answer's text, and
  // a line about the commit (null when there's nothing to say of it).
  commit(reply: string, ask: (text: string) => Promise<TurnResult>): Promise<{ text: string; line: string | null }>;
  // What it wrote, thrown away: the answer was stopped or failed.
  drop(why: string): Promise<void>;
}

export const modeOf = (m: Pick<ChatMessage, 'mode'>): ChatMode => m.mode ?? 'ask';

// What the agent reads with a turn in Cambiar, and with the first in
// Preguntar after one: it can't edit any more.
export const CHANGE_TEXT = [
  'En este turno puedes cambiar el código. Tu carpeta es ahora la rama del cambio, no la copia donde lees en Preguntar: usa rutas relativas, porque una ruta completa de antes es de la copia. Lo cambias con tus herramientas de edición (Edit y Write, o apply_patch) o con comandos.',
  'Corres cualquier comando con Bash: git, buscar, encadenar, un script, las pruebas, instalar dependencias. Para una edición suelta conviene Edit: de lo que cambia un comando, ronin te pregunta al terminar qué archivos son parte del cambio. Si el mismo cambio se repite en muchos, sí conviene uno: un codemod, el `--fix` del linter o un script.',
  'Si las pruebas necesitan una base de datos u otro servicio del compose del repositorio, levántalo con `ronin-act services.up` y apunta las pruebas a los puertos que devuelve, o córrelas dentro del servicio con `ronin-act services.run`. Siguen arriba mientras dure la conversación.',
  // Each turn, not only in the introduction: a session resumed from before #1447 never read it there.
  'Si `ronin-act` lista `preview.restart`, la preview está arriba y corre desde tu carpeta, pero solo muestra lo que su servicio recarga solo. Antes de responder, mira cómo arranca el servicio que usa lo que cambiaste (su comando en el compose o en `ronin.app.json`): si no recarga ese cambio, corre `ronin-act preview.restart` una vez, después de tu última edición, y di cómo quedó. No le dejes el reinicio a la persona.',
  'Haz solo lo que te pide el mensaje. No hagas commit ni push, no cambies de rama y no actúes en GitHub: al terminar tu respuesta, ronin hace un commit con lo que cambiaste, sin enviarlo, y uno tuyo se deshace; quien te lo pidió decide si se envía.',
  'Responde en texto qué cambiaste y en qué archivos, y termina con una línea `Commit: <asunto>`, el asunto del commit.',
].join(' ');
export const ASK_AGAIN_TEXT =
  '(Este turno es de Preguntar otra vez: tu carpeta vuelve a ser la copia aparte de la rama, con lo que ya cambiaste. Lees y corres comandos; lo que cambies ahí no llega a ningún lado.)';
