import { useSnapshot } from '@apps/dashboard/src/shell/hooks.js';

// What Ajustes shows by how the installation works (platform/config/install.ts).

// One person on their own machine: no team, no portal, no mail.
export const useOnePerson = (): boolean => useSnapshot().install?.people === 'one';

// What prints a Claude token: the wizard's command, or the server's compose.
export const useTokenCommand = (): string => (useOnePerson() ? 'scripts/local.sh claude-token' : 'docker compose exec ronin claude setup-token');

// Where what isn't edited in Ajustes is written.
export const ENV_FILE = { one: '.env.personal', many: '.env' };
