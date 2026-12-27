import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { asAgent, type AgentUser } from '../own-user.js';

// The network's rule that leaves the agents of a repo that blocks no way out
// but the proxy (scripts/agent-net.sh). ronin doesn't put it there, nor may
// it: it tries it, as one of those users, and without it none starts.
//
// Tried on this machine's own addresses, where nothing depends on the
// Internet: with the rule the kernel forbids them; without it they answer.

const PROBE = `
const own = Object.values(require('node:os').networkInterfaces()).flat().filter((a) => !a.internal && !a.address.startsWith('fe80:'));
Promise.all(own.map(({ address }) => new Promise((done) => {
  const socket = require('node:net').connect({ host: address, port: 9 });
  const end = (said) => { socket.destroy(); done(said); };
  socket.on('connect', () => end('CONNECTED'));
  socket.on('error', (error) => end(error.code));
  setTimeout(end, 2000, 'TIMEOUT');
}))).then((said) => { process.stdout.write(said.join(' ')); process.exit(0); });
`;
const FORBIDDEN = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'EACCES', 'EPERM']);

export async function requireNetRule(user: AgentUser): Promise<void> {
  // An installation without that service (by hand): the proxy alone.
  if (!config.agentNetRule) return;

  const { stdout } = await host().exec(process.execPath, ['-e', PROBE], { ...asAgent(user, { env: { HOME: '/' } }), cwd: '/' });
  const open = stdout.split(' ').filter((said) => said && !FORBIDDEN.has(said));
  if (open.length)
    throw new Error(
      'la regla de red de los agentes no está puesta, y este repositorio bloquea los sitios no permitidos: revisa el servicio agent-net (docker compose logs agent-net)',
    );
}
