#!/usr/bin/env bash
# The candidates (docs, «Publicar una versión»): reads the tags, one per line.
#   git tag | scripts/candidates.sh pending          the last one, if no version came after it
#   git tag | scripts/candidates.sh before <versión>  the ones that version leaves behind
set -euo pipefail
usage() { echo 'uso: git tag | scripts/candidates.sh pending | before <versión>' >&2; exit 2; }

VERSION='^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}-(rc\.)?[0-9]+$'

# Oldest first. A day's candidates go before its versions: `~` sorts before anything.
in_order() { { grep -E "$VERSION" || true; } | sed 's/-rc\./~/' | sort -V | sed 's/~/-rc./'; }

case "${1:-}" in
  pending)
    in_order | tail -n 1 | { grep -F -- '-rc.' || true; }
    ;;
  before)
    version="${2:-}"
    [[ "$version" =~ $VERSION ]] || usage
    { cat; echo; echo "$version"; } | in_order | sed "/^$version\$/,\$d" | { grep -F -- '-rc.' || true; }
    ;;
  *) usage ;;
esac
