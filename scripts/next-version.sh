#!/usr/bin/env bash
# The next version of a day (docs, «Publicar una versión»): reads the tags, one
# per line, and prints the one that follows. With `rc`, the next candidate.
#   git tag | scripts/next-version.sh 2026.12.24      →  v2026.12.24-2
#   git tag | scripts/next-version.sh 2026.12.21 rc   →  v2026.12.21-rc.1
set -euo pipefail
usage='uso: git tag | scripts/next-version.sh <año.mes.día> [rc]'
day="${1:?$usage}"
kind="${2:-}"
case "$kind" in '' | rc) ;; *) echo "$usage" >&2; exit 2 ;; esac

last=0 last_candidate=0
while IFS= read -r tag || [ -n "$tag" ]; do
  [[ "$tag" =~ ^v"$day"-(rc\.)?([1-9][0-9]*)$ ]] || continue
  number="${BASH_REMATCH[2]}"

  if [ -n "${BASH_REMATCH[1]}" ]; then
    [ "$number" -le "$last_candidate" ] || last_candidate="$number"
  else
    [ "$number" -le "$last" ] || last="$number"
  fi
done

if [ -z "$kind" ]; then
  echo "v$day-$((last + 1))"
  exit 0
fi

# A day's candidates go before its versions: one after them would look older.
if [ "$last" -gt 0 ]; then
  echo "Ya hay una versión del $day: la candidata va con la fecha del día siguiente." >&2
  exit 1
fi

echo "v$day-rc.$((last_candidate + 1))"
