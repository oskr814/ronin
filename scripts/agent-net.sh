#!/bin/sh
# The way out of the agents of a repo that blocks (src/platform/agents/egress/):
# only this machine, where ronin's proxy is. Run by compose's `agent-net`, the
# only service that may change the network, in the one the others share (net).
#
# It's told by user: those repos' agents have uids of their own
# (agent-user.ts, over RONIN_AGENT_UID_BASE=1500, the image's). What ronin
# starts as them but isn't the agent (an app's steps) goes in a group apart,
# and isn't held. ronin tries it before each agent (net-rule.ts).
set -eu

UIDS=7501-8500
APART=27501-28500
CHAIN=RONIN-AGENTS

# A kernel without nf_tables: the image brings the older ones too.
iptables -w -L OUTPUT >/dev/null 2>&1 || PATH="/usr/local/sbin/.iptables-legacy:$PATH"

# In one step, so there's never a moment without them.
rules() {
  "$1-restore" -w --noflush <<EOF
*filter
:$CHAIN - [0:0]
-A $CHAIN -m owner --gid-owner $APART -j RETURN
$3
-A $CHAIN -d $2 -j RETURN
-A $CHAIN -j REJECT --reject-with $4
COMMIT
EOF
  "$1" -w -C OUTPUT -m owner --uid-owner "$UIDS" -j "$CHAIN" 2>/dev/null || "$1" -w -I OUTPUT 1 -m owner --uid-owner "$UIDS" -j "$CHAIN"
}

there() {
  "$1" -w -C OUTPUT -m owner --uid-owner "$UIDS" -j "$CHAIN" 2>/dev/null && "$1" -w -C "$CHAIN" -j REJECT --reject-with "$2" 2>/dev/null
}

# Docker's DNS is on loopback and asks outside for whoever asks it: the
# proxy finds the sites, so an agent doesn't need it.
v4() { rules iptables 127.0.0.0/8 "-A $CHAIN -d 127.0.0.11 -j REJECT --reject-with icmp-admin-prohibited" icmp-admin-prohibited; }
v6() { rules ip6tables ::1/128 '' icmp6-adm-prohibited; }
# Read, not measured: a file of /proc always says it's empty.
has_v6() { [ -n "$(cat /proc/net/if_inet6 2>/dev/null)" ]; }

trap 'exit 0' TERM INT
said=''
while :; do
  there iptables icmp-admin-prohibited || v4
  ! has_v6 || there ip6tables icmp6-adm-prohibited || v6
  [ -n "$said" ] || echo "ronin: los agentes de un repositorio que bloquea salen solo por el proxy"
  said=1
  sleep 30 &
  wait $!
done
