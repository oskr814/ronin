#!/usr/bin/env bash
# Changes the key that seals the integrations' credentials in the database
# (RONIN_CONNECTIONS_KEY): when someone who shouldn't may have seen it, or
# from time to time.
#   scripts/rotate-key.sh [--server | --personal] [--yes]
#     --server, --personal   which installation, when this folder has both
#     --yes                  doesn't ask for confirmation
# ronin stops while everything is sealed again, all or nothing, and starts
# with the new key. The new one waits in the .env, as
# RONIN_CONNECTIONS_KEY_NEXT, until it's done: cut halfway, running this
# again finishes it. No key is ever shown.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
# shellcheck source=scripts/image.sh
. scripts/image.sh

fail() { echo "ronin: $*" >&2; exit 1; }

which="" yes=false
for arg in "$@"; do
  case "$arg" in
    --yes) yes=true ;;
    --server | --personal) which="$arg" ;;
    *) echo "uso: scripts/rotate-key.sh [--server | --personal] [--yes]" >&2; exit 2 ;;
  esac
done
choose_installation "$which"
[ "$MODE" != runner ] || fail "un runner no tiene esta clave: se cambia en el nodo central."
[ -n "$(env_value RONIN_CONNECTIONS_KEY)" ] || fail "falta RONIN_CONNECTIONS_KEY en $ENV_FILE: no hay una clave que cambiar."
[ -n "$(compose ps -q --status running postgres)" ] || fail "la base no está corriendo. Levanta ronin y vuelve a intentarlo."

services=(ronin)
[ "$MODE" = personal ] || services+=(runner)

# From a try before, if it was cut: part of the database may already need it.
made=false
if [ -z "$(env_value RONIN_CONNECTIONS_KEY_NEXT)" ]; then
  made=true
  env_write RONIN_CONNECTIONS_KEY_NEXT "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
fi

# Before anything used it: out, if it was made now.
leave() {
  ! $made || env_write RONIN_CONNECTIONS_KEY_NEXT ''
  fail "$*"
}

# Both keys reach it through its env_file, never as arguments.
reseal() { compose run --rm --no-deps -T --entrypoint node ronin dist/apps/cli/rotate-key.js "$@" < /dev/null; }

# Cut between the two changes of the .env, below: only the last one is left.
if [ "$(env_value RONIN_CONNECTIONS_KEY)" != "$(env_value RONIN_CONNECTIONS_KEY_NEXT)" ]; then
  # Before stopping anything: that it can be done.
  reseal --check || leave "no se cambió nada, y ronin sigue como estaba."

  if ! $yes; then
    [ -t 0 ] || leave "hace falta confirmarlo en una terminal, o agregar --yes. No se cambió nada."
    echo "ronin se detiene mientras tanto. Si hay corridas en curso, primero espera a que terminen (hasta 45 minutos)."
    read -r -p "¿Seguir? [s/N] " answer || true
    [[ "$answer" =~ ^[sS]([iI]|í|Í)?$ ]] || leave "no se cambió nada."
  fi

  echo "ronin: deteniendo; espera a las corridas en curso"
  compose stop "${services[@]}"
  if ! reseal; then
    compose up -d --no-deps "${services[@]}"
    fail "no se pudo cambiar la clave, y ronin volvió a arrancar con la de antes. Para intentarlo otra vez, corre lo mismo."
  fi
  env_write RONIN_CONNECTIONS_KEY "$(env_value RONIN_CONNECTIONS_KEY_NEXT)"
fi
env_write RONIN_CONNECTIONS_KEY_NEXT ''
compose up -d --no-deps "${services[@]}"

echo "ronin: listo, con la clave nueva."
if [ "$MODE" = server ]; then
  echo "Haz un respaldo ahora (scripts/backup.sh). Los de antes llevan la clave vieja en su .env: para restaurar uno, usa --env."
fi
echo "Si la base o un respaldo también pudieron quedar expuestos, cambia además las credenciales en GitHub, Claude y lo demás que tengas conectado: esta clave solo protege las que están guardadas."
