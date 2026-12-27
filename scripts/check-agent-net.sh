#!/usr/bin/env bash
# The network's rule for the agents of a repo that blocks (scripts/agent-net.sh),
# tried for real: compose.yml's own services, in a project of their own, and
# processes with each kind of user in that network.
#   scripts/check-agent-net.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

export COMPOSE_PROJECT_NAME="ronin-check-net-$$" SERVER_PORT="${CHECK_PORT:-39399}"
NODE="$(sed -n 's/^FROM \(node:[^ ]*\) AS base$/\1/p' Dockerfile)"
WORK="$(mktemp -d)"
# With IPv6 too: it has a rule of its own.
cat > "$WORK/v6.yml" <<'EOF'
networks:
  default:
    enable_ipv6: true
    ipam: { config: [{ subnet: 'fd00:726f:6e69:6e::/64' }] }
EOF
export COMPOSE_FILE="compose.yml:$WORK/v6.yml"
cleanup() { docker compose down -t 1 --volumes >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

docker compose up -d --quiet-pull net agent-net
for _ in $(seq 1 30); do
  docker compose logs agent-net 2>/dev/null | grep -q 'solo por el proxy' && break
  sleep 1
done
docker compose logs --no-log-prefix agent-net

docker run --rm -i --network "container:$(docker compose ps -q net)" --entrypoint node "$NODE" --input-type=commonjs - <<'EOF'
const { execFile } = require('node:child_process');
const { createServer } = require('node:net');
const all = Object.values(require('node:os').networkInterfaces()).flat().filter((a) => !a.internal && !a.address.startsWith('fe80:'));
const own = ['IPv4', 'IPv6'].map((family) => all.find((a) => a.family === family).address);

// What each user gets from the machine's own addresses, loopback, a site and the DNS.
const TRY = `
const at = (host, port) => new Promise((done) => {
  const s = require('node:net').connect({ host, port });
  s.on('connect', () => { s.destroy(); done('ok'); }).on('error', (e) => done(e.code));
  setTimeout(done, 5000, 'TIMEOUT');
});
const dns = new Promise((done) => require('node:dns').lookup('registry.npmjs.org', (e) => done(e ? 'no' : 'ok')));
Promise.all([at(process.argv[1], 4555), at(process.argv[2], 4555), at('127.0.0.1', 4555), at('1.1.1.1', 443), dns]).then((r) => { console.log(r.join(' ')); process.exit(0); });
`;

createServer((s) => s.destroy()).listen(4555, '::', () => {
  // In children: this process has to be answering meanwhile.
  const run = (uid, gid) => new Promise((done, fail) =>
    execFile(process.execPath, ['-e', TRY, ...own], { uid, gid, cwd: '/' }, (e, out) => (e ? fail(e) : done(out.trim()))));
  Promise.all([run(7501, 11501), run(8500, 8500), run(7501, 27501), run(6501, 11501), run(0, 0)]).then((got) => {
    const [first, last, app, open, root] = got;
    console.log({ first, last, app, open, root });
    const held = 'EHOSTUNREACH EACCES ok EHOSTUNREACH no';
    const free = 'ok ok ok ok ok';
    const good = first === held && last === held && [app, open, root].every((r) => r === free);
    console.log(good ? 'regla de red: bien' : 'regla de red: MAL');
    process.exit(good ? 0 : 1);
  });
});
EOF
