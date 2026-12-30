import { config } from '@platform/config/config.js';
import type { PortalUser } from './types.js';

// The role Pedidos (#1467): an account that enters the dashboard only to
// ask, without being of the team. Every account without a login has it
// (#1484). It has no login: its
// session is of the account, under a name no login can have (isLogin asks
// for a letter or a number first), so nothing that looks for a member of the
// team finds one.

const PREFIX = '~';

export const askerSession = (id: string) => `${PREFIX}${id.toLowerCase()}`;
export const isAskerSession = (login: string) => login.startsWith(PREFIX);

// Whether the account is of someone who asks in the dashboard, now: with the
// setting off, nobody does. With a login, it's someone of the team's.
export const asksHere = (user: PortalUser): boolean => config.requestsInDashboard && !user.login && !user.disabled;

// Whether it enters: only with an application to ask in. Someone taken off
// the team keeps their account, and doesn't come back in through here.
export const entersToAsk = (user: PortalUser): boolean => asksHere(user) && user.grants.length > 0;

// Where whoever asks goes on, which is what their emails link to: the
// dashboard, or the portal while the setting is off.
export const askingUrl = (): string => (config.requestsInDashboard ? config.dashboard.url : config.portal.url);
