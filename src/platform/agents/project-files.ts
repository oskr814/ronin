import { host } from '../host/host.js';
import { asAgent, type AgentUser } from './agent-user.js';

// Takes out of a checkout what an agent loads on its own (its projectFiles):
// an untrusted author's would be instructions to it. In every folder, not
// only the root: an agent also loads the ones next to a file it reads. As
// the checkout's user: root never touches what the author controls. `find`
// doesn't follow a link out of the checkout.
export async function removeProjectFiles(dir: string, names: readonly string[], user: AgentUser | null): Promise<void> {
  if (!names.length) return;

  const named = names.flatMap((name, i) => [...(i ? ['-o'] : []), '-name', name]);
  const args = ['.', '-path', './.git', '-prune', '-o', '(', ...named, ')', '-prune', '-exec', 'rm', '-rf', '--', '{}', '+'];
  await host().exec('find', args, user ? asAgent(user, { cwd: dir }) : { cwd: dir });
}
