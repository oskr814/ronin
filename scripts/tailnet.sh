#!/usr/bin/env bash
# The dashboard of personal mode on the tailnet, with this machine's own
# Tailscale. Sourced by local.sh and uninstall.sh, with ENV_FILE and
# env_value (scripts/image.sh) already set.
#   RONIN_TAILNET_URL in ENV_FILE   where it's published: ronin answers to
#                                   that address too
# `tailscale serve`, never `funnel`: only the tailnet gets there. The
# previews stay on this machine: on the dashboard's host, the code of a pull
# request would get its session (cookies don't tell ports apart).

# The CLI, or the one inside the app of macOS, which isn't in the PATH.
tailscale_cli() {
  local app=/Applications/Tailscale.app/Contents/MacOS/Tailscale
  if command -v tailscale >/dev/null 2>&1; then tailscale "$@"
  elif [ -x "$app" ]; then TAILSCALE_BE_CLI=1 "$app" "$@"
  else return 127
  fi
}

tailnet_port() {
  local port="${1##*:}"
  echo "${port%%/*}"
}

# Where ronin listens on this machine: what the tailnet's port goes to.
tailnet_target() { echo "http://127.0.0.1:${RONIN_PORT:-$(env_value RONIN_PORT | grep . || echo 3940)}"; }

# What Tailscale serves, in one line without spaces.
tailnet_served() { tailscale_cli serve status --json 2>/dev/null | tr -d ' \t\n' || true; }

# Whether port $2 of what's served ($1) goes to $3, and nothing else does.
tailnet_goes_to() { [[ "$1" == *":$2\":{\"Handlers\":{\"/\":{\"Proxy\":\"$3\"}}}"* ]]; }

# This machine's name on the tailnet, or nothing if it isn't connected.
tailnet_host() {
  local status
  status="$(tailscale_cli status --json --peers=false 2>/dev/null | tr -d ' \t\n')" || return 0
  [[ "$status" == *'"BackendState":"Running"'* ]] || return 0
  printf '%s' "$status" | sed -nE 's/.*"DNSName":"([A-Za-z0-9.-]+[A-Za-z0-9])\.?".*/\1/p'
}

# Publishes it on port $1 (the one it has, or 8443) and writes it down.
tailnet_publish() {
  local old host served port target
  old="$(env_value RONIN_TAILNET_URL)"
  port="${1:-$([ -z "$old" ] || tailnet_port "$old")}"
  port="${port:-8443}"
  [[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$port" -le 65535 ] || { echo "ronin: «$port» no es un puerto." >&2; return 2; }

  tailscale_cli version >/dev/null 2>&1 || { echo "ronin: falta Tailscale en esta máquina: https://tailscale.com/download" >&2; return 1; }
  host="$(tailnet_host)"
  [ -n "$host" ] || { echo "ronin: esta máquina no está conectada a la tailnet, o no tiene un nombre ahí (MagicDNS). Se puede ver con: tailscale status" >&2; return 1; }

  target="$(tailnet_target)"
  served="$(tailnet_served)"
  if [[ "$served" == *":$port\":true"* ]]; then
    echo "ronin: el puerto $port está abierto a Internet con Tailscale Funnel. Hace falta otro puerto: scripts/local.sh tailnet <puerto>" >&2
    return 1
  fi
  # Its own from before may go to another port of this machine (RONIN_PORT).
  if [[ "$served" == *"\"$port\":{"* ]] && ! tailnet_goes_to "$served" "$port" "$target" && [ "$old" != "https://$host:$port" ]; then
    echo "ronin: Tailscale ya publica otra cosa en el puerto $port. Hace falta otro puerto: scripts/local.sh tailnet <puerto>" >&2
    return 1
  fi

  # Without HTTPS on the tailnet, it says where to turn it on.
  tailscale_cli serve --bg --https="$port" "$target" || {
    echo "ronin: no se pudo publicar con tailscale serve. No se cambió nada." >&2
    return 1
  }
  if [ -n "$old" ] && [ "$(tailnet_port "$old")" != "$port" ]; then tailnet_close "$old"; fi
  env_write RONIN_TAILNET_URL "https://$host:$port"
}

# Takes $1 off the tailnet, if what's there is still ronin's.
tailnet_close() {
  local port served
  port="$(tailnet_port "$1")"
  served="$(tailnet_served)"
  if ! tailnet_goes_to "$served" "$port" "$(tailnet_target)"; then
    [[ "$served" != *"\"$port\":{"* ]] \
      || echo "ronin: lo que Tailscale publica en el puerto $port ya no es este tablero, y se queda. Se quita con: tailscale serve --https=$port off" >&2
    return 0
  fi
  tailscale_cli serve --https="$port" off >/dev/null 2>&1 \
    || echo "ronin: no se pudo quitar de la tailnet. Se quita con: tailscale serve --https=$port off" >&2
}

# Out of the tailnet, and forgotten.
tailnet_unpublish() {
  local url
  url="$(env_value RONIN_TAILNET_URL)"
  [ -n "$url" ] || return 0
  tailnet_close "$url"
  env_write RONIN_TAILNET_URL ''
}

# The dashboard's link $1 at the tailnet's address, if it has one; and if
# Tailscale no longer serves it (a reset, another RONIN_PORT), how to go back.
tailnet_print_link() {
  local url
  url="$(env_value RONIN_TAILNET_URL)"
  [ -n "$url" ] || return 0
  if ! tailnet_goes_to "$(tailnet_served)" "$(tailnet_port "$url")" "$(tailnet_target)"; then
    echo "ronin: Tailscale ya no publica el tablero. Para volver a publicarlo: scripts/local.sh tailnet"
    return 0
  fi
  echo "Desde otro equipo de la tailnet, el mismo enlace:"
  echo "  $url/${1#http://*/}"
}
