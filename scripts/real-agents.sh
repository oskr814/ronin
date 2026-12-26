#!/usr/bin/env bash
# pnpm test:agents: the tests with the real Claude Code and Codex (#1490),
# those of agents.json, against a made-up models' API: no account, no quota.
# Installs them as ronin does, with their hash checked, in REAL_AGENTS_DIR
# (by default a folder of the system's temporary ones, kept for the next time).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$(uname -s)" != Linux ]; then
  echo "Los programas de agents.json son para Linux: esta prueba corre en el CI o en un contenedor." >&2
  exit 1
fi

export REAL_AGENTS_DIR="${REAL_AGENTS_DIR:-${TMPDIR:-/tmp}/ronin-real-agents}"
mkdir -p "$REAL_AGENTS_DIR"

# At once: each one is its own download.
pids=()
for kind in claude codex; do
  env -u CLAUDE_COMMAND -u CODEX_COMMAND RONIN_AGENTS_DIR="$REAL_AGENTS_DIR" pnpm exec tsx src/apps/cli/agent-program.ts "$kind" &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done

exec bash scripts/test.sh src/platform/integrations/real-agents
