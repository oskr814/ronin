import { log } from '@platform/logger.js';
import type { Seen } from '@domains/access/by-email.js';
import type { Behind } from './ports.js';

// Who opens each preview, and whether they see its repo in the dashboard.
// What it finds goes to the log, once per person, preview and reason each
// hour.

const TOLD_MS = 60 * 60_000;
// How long an answer holds: a page makes dozens of requests at once.
const TTL_MS = 5_000;

export function createWatch(see: (email: string, repo: string) => Promise<Seen>, now: () => number = Date.now) {
  const answers = new Map<string, number>();
  const told = new Map<string, number>();
  const fresh = (map: Map<string, number>, key: string, ms: number) => {
    const at = map.get(key);
    if (at !== undefined && now() - at < ms) return true;

    for (const [old, when] of map) if (now() - when >= ms) map.delete(old);
    map.set(key, now());

    return false;
  };

  return async (email: string | null, { repo, pr }: Behind): Promise<void> => {
    if (fresh(answers, `${email} ${repo} ${pr}`, TTL_MS)) return;

    try {
      const seen: Seen = email ? await see(email, repo) : { ok: false, why: 'Tailscale no dice de quién es el dispositivo' };
      if (seen.ok || fresh(told, `${email} ${repo} ${pr} ${seen.why}`, TOLD_MS)) return;

      log.info(`preview pull request #${pr} de ${repo}: ${email ?? 'un dispositivo sin cuenta'} entró, y no tendría acceso: ${seen.why}`);
    } catch (error) {
      log.error(`preview pull request #${pr} de ${repo}: no se pudo comprobar quién entró`, error);
    }
  };
}
