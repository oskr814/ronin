import { loadRepos } from '@platform/config/repos.js';
import { sees } from './access.js';
import { findUserByEmail, normalizeEmail } from './accounts.js';
import { adminsOf, readTeam, teamAccess } from './team.js';

// Whether whoever has this email sees the repo in the dashboard: for a door
// that knows them by it and not by a session (the previews', previews/gate).
// The same rule as the dashboard's (teamAccess), and the same people: their
// account active, and in the team.

export type Seen = { ok: true; login: string } | { ok: false; why: string };

export async function seesByEmail(email: string, repo: string): Promise<Seen> {
  const wanted = normalizeEmail(email);
  const [account, team, entries] = await Promise.all([findUserByEmail(wanted), readTeam(), loadRepos()]);
  if (account?.disabled) return { ok: false, why: 'su cuenta está desactivada' };
  if (account && !account.login) return { ok: false, why: 'su cuenta solo hace pedidos' };

  // Someone of the team who has no account of ronin yet has the email of their profile.
  const login = account?.login ?? Object.entries(team.people).find(([, m]) => m.email && normalizeEmail(m.email) === wanted)?.[0];
  if (!login) return { ok: false, why: 'ningún usuario tiene ese correo' };
  if (!team.people[login] && !adminsOf(team).includes(login)) return { ok: false, why: 'no está en el equipo' };

  const access = await teamAccess(
    { login },
    entries.filter((entry) => entry.productRepo === repo),
  );

  return sees(access, repo) ? { ok: true, login } : { ok: false, why: 'no ve ese repositorio' };
}
