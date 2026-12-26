#!/usr/bin/env bash
# The next version of a day (docs, «Publicar una versión»): reads the tags, one
# per line, and prints the one that follows.
#   git tag | scripts/next-version.sh 2026.12.24   →  v2026.12.24-2
set -euo pipefail
day="${1:?uso: git tag | scripts/next-version.sh <año.mes.día>}"

last=0
while IFS= read -r tag || [ -n "$tag" ]; do
  [[ "$tag" == "v$day-"* ]] || continue
  number="${tag#"v$day-"}"
  if [[ "$number" =~ ^[1-9][0-9]*$ ]] && [ "$number" -gt "$last" ]; then last="$number"; fi
done

echo "v$day-$((last + 1))"
