#!/usr/bin/env bash
# Backs up a Docker Compose installation of ronin (#235, stage 5) into
# <dest>/<YYYY-MM-DD>/, each file but the manifest encrypted with age for
# BACKUP_AGE_RECIPIENTS (public keys, in .env): whoever gets hold of the
# backups can't open them without a private key kept off this machine.
# Nothing of it is written unencrypted, not even for a moment.
#   ronin.dump.age      the database (pg_dump, custom format)
#   files.tar.gz.age    the data volume (ronin-files): repos.json, the
#                       requests' images, the meetings' notes, the runs'
#                       transcripts, logs…
#   env.age             the .env, with its secrets
#   manifest            when, and which version of ronin
# Not backed up: the repos volume and Docker's (they rebuild themselves), nor
# the Claude accounts (each installation does its own `claude login`).
#
#   scripts/backup.sh [dest]        dest: BACKUP_DIR in .env, or ./backups
#   scripts/backup.sh enable [HH:MM]  one every day (03:15), by a service of
#                                   this machine's (systemd or launchd): the
#                                   first one, right away
#   scripts/backup.sh disable       takes it out
#   scripts/backup.sh status        whether it's on, and how the last one went
#   scripts/backup.sh --prune dir   only the retention
# Needs `age` on this machine. Without BACKUP_AGE_RECIPIENTS it refuses:
# an unencrypted copy of the database and the .env opens every token
# ronin keeps.
# Keeps the last 7 daily backups and, before them, the newest of each of 4
# weeks. One per day: a second run the same day replaces it. How the last one
# went is in updates/backup.json, which the dashboard shows, and the daily's
# output in backup.log.
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/.."

KEEP_DAILY=7
KEEP_WEEKLY=4

# The ISO week of a day (YYYY-MM-DD): GNU's date, or macOS's.
iso_week() {
  date -d "$1" +%G-%V 2>/dev/null || date -j -f %Y-%m-%d "$1" +%G-%V
}

# The backups of `dir`, newest first: the first KEEP_DAILY stay, and after
# them the newest of each ISO week not seen yet, up to KEEP_WEEKLY. The rest go.
prune() {
  local dir="$1" daily=0 weekly=0 seen=" " name week
  for name in $(ls -1 "$dir" | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' | sort -r); do
    week="$(iso_week "$name")"
    if [ "$daily" -lt "$KEEP_DAILY" ]; then
      daily=$((daily + 1))
      seen="$seen$week "
    elif [[ "$seen" != *" $week "* && "$weekly" -lt "$KEEP_WEEKLY" ]]; then
      weekly=$((weekly + 1))
      seen="$seen$week "
    else
      rm -rf "${dir:?}/$name"
      echo "respaldo: borrado $name"
    fi
  done
}

if [ "${1:-}" = "--prune" ]; then
  prune "${2:?Uso: $0 --prune <carpeta>}"
  exit 0
fi

# What the dashboard reads (src/platform/version/backups.ts): every word is
# this script's. Without permission to write it, there's a backup all the same.
BOX=updates
REPORT="$BOX/backup.json"
DAILY="$BOX/backup-daily"
LOG=backup.log
report() {
  local now last tmp
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  last="$(sed -n 's/.*"lastAt":"\([0-9TZ:-]*\)".*/\1/p' "$REPORT" 2>/dev/null || true)"
  [ "$1" != 'done' ] || last="$now"
  (umask 022; mkdir -p "$BOX") 2>/dev/null || true
  if ! tmp="$(mktemp "$BOX/.backup.XXXXXX" 2>/dev/null)"; then
    echo "respaldo: aviso: no se puede escribir en $BOX, y el tablero no puede decir cómo fue" >&2
    return 0
  fi
  printf '{"state":"%s","reason":"%s","at":"%s","lastAt":"%s"}\n' "$1" "${2:-}" "$now" "$last" > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$REPORT"
}

env_value() { grep -s "^$1=" .env | tail -1 | cut -d= -f2- || true; }

# Sets REASON, what the dashboard says when it can't be done.
REASON=interrupted
ready() {
  recipients="${BACKUP_AGE_RECIPIENTS:-$(env_value BACKUP_AGE_RECIPIENTS)}"
  if [ -z "$recipients" ]; then
    REASON=key
    echo "respaldo: falta BACKUP_AGE_RECIPIENTS en .env, la clave pública de age con la que se cifra (age-keygen; la privada, fuera de esta máquina)" >&2
    return 1
  fi
  if ! command -v age >/dev/null; then
    REASON=age
    echo "respaldo: falta age en esta máquina (apt install age, o brew install age)" >&2
    return 1
  fi
}

# --- The daily one ---

HERE="$PWD"
NAME="ronin-backup-$(printf '%s' "$HERE" | cksum | cut -d' ' -f1)"
AGENT="$HOME/Library/LaunchAgents/$NAME.plist"
# As scripts/updates.sh: root's service is the system's; anyone else's, their own.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
if [ "$(id -u)" = 0 ]; then
  UNITS=/etc/systemd/system
  ctl() { systemctl "$@"; }
else
  UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  ctl() { systemctl --user "$@"; }
fi

manager() {
  if [ "$(uname)" = Darwin ]; then
    echo launchd
  elif command -v systemctl >/dev/null 2>&1 && ctl show-environment >/dev/null 2>&1; then
    echo systemd
  fi
}

# Persistent: with the machine off at that time, it goes when it's back.
write_systemd() {
  mkdir -p "$UNITS"
  cat > "$UNITS/$NAME.service" <<EOF
[Unit]
Description=Respalda la instalación de ronin de $HERE

[Service]
Type=oneshot
WorkingDirectory=$HERE
Environment="PATH=$PATH"
${DOCKER_HOST:+Environment="DOCKER_HOST=$DOCKER_HOST"}
ExecStart=/usr/bin/env bash "$HERE/scripts/backup.sh" daily
EOF
  cat > "$UNITS/$NAME.timer" <<EOF
[Unit]
Description=Respalda cada día la instalación de ronin de $HERE

[Timer]
OnCalendar=*-*-* $1:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
  ctl daemon-reload
  ctl start "$NAME.service" || return 1
  ctl enable --now "$NAME.timer" 2>/dev/null || return 1
  # Theirs stops when they log out, unless the machine is told to keep it.
  if [ "$(id -u)" != 0 ] && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
    loginctl enable-linger 2>/dev/null \
      || echo "respaldo: el servicio para al cerrar tu sesión en esta máquina. Para que siga: sudo loginctl enable-linger $(id -un)"
  fi
}

remove_systemd() {
  ctl disable --now "$NAME.timer" 2>/dev/null || true
  rm -f "$UNITS/$NAME.timer" "$UNITS/$NAME.service"
  ctl daemon-reload
}

# With the machine asleep at that time, launchd does it when it wakes up.
write_launchd() {
  mkdir -p "$(dirname "$AGENT")"
  cat > "$AGENT" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$NAME</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$HERE/scripts/backup.sh</string><string>daily</string>
  </array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$PATH</string>
    ${DOCKER_HOST:+<key>DOCKER_HOST</key><string>$DOCKER_HOST</string>}
  </dict>
  <key>StartCalendarInterval</key><dict>
    <key>Hour</key><integer>$((10#${1%:*}))</integer>
    <key>Minute</key><integer>$((10#${1#*:}))</integer>
  </dict>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/$NAME" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$AGENT" || return 1
  # It answers at once: it's over when it says how it went, or an hour later.
  local was
  was="$(cat "$REPORT" 2>/dev/null || true)"
  launchctl kickstart "gui/$(id -u)/$NAME" || return 1
  for _ in $(seq 1 1800); do
    [ "$(cat "$REPORT" 2>/dev/null || true)" = "$was" ] || break
    sleep 2
  done
  grep -q '"state":"done"' "$REPORT" 2>/dev/null
}

remove_launchd() {
  launchctl bootout "gui/$(id -u)/$NAME" 2>/dev/null || true
  rm -f "$AGENT"
}

enable() {
  local at="${1:-03:15}" which image
  [[ "$at" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || { echo "respaldo: la hora va como 03:15" >&2; exit 2; }
  [ -f .env ] || { echo "respaldo: aquí no hay una instalación de servidor: falta .env" >&2; exit 1; }
  ready || exit 1
  which="$(manager)"
  if [ -z "$which" ]; then
    echo "respaldo: esta máquina no tiene systemd ni launchd. Con cron: ${at#*:} ${at%:*} * * * cd $HERE && scripts/backup.sh >> $LOG 2>&1" >&2
    exit 1
  fi
  # They go inside the service's file, where these mean something else.
  case "$HERE$PATH${DOCKER_HOST:-}" in
    *[\"\\\&\<\>%$]* | *$'\n'*) echo "respaldo: la ruta de la instalación o PATH tienen caracteres que el servicio no admite (\" \\ & < > % \$)" >&2; exit 1 ;;
  esac
  (umask 022; mkdir -p "$BOX") 2>/dev/null || true
  # Docker makes it root's when the installation started before it was there.
  if [ ! -w "$BOX" ]; then
    image="$(docker compose config --images | grep -m1 -E '(^|/)ronin:')"
    docker run --rm --network none -v "$HERE/$BOX:/box" --entrypoint chown "$image" "$(id -u):$(id -g)" /box \
      || { echo "respaldo: no se pudo preparar $BOX" >&2; exit 1; }
  fi

  echo "respaldo: haciendo el primero, con el servicio"
  rm -f "$DAILY"
  if ! "write_$which" "$at"; then
    "remove_$which"
    echo "respaldo: el servicio no pudo respaldar, y se quitó. Lo que dijo ($LOG):" >&2
    tail -n 5 "$LOG" >&2 2>/dev/null || true
    exit 1
  fi
  echo "$at" > "$DAILY"
  chmod 644 "$DAILY"
  tail -n 5 "$LOG" 2>/dev/null || true
  echo "respaldo: listo. Habrá uno cada día a las $at, y el tablero avisa si falla. Falta llevarlos a otra máquina: si esta se pierde, se pierden con ella."
}

disable() {
  local which
  which="$(manager)"
  [ -z "$which" ] || "remove_$which"
  rm -f "$DAILY"
  echo "respaldo: listo, ya no se hace cada día. Los que hay se quedan. Para hacer uno: scripts/backup.sh"
}

status() {
  local last
  if [ -f "$DAILY" ]; then echo "respaldo: cada día a las $(cat "$DAILY")"; else echo "respaldo: no hay uno diario. Para tenerlo: scripts/backup.sh enable"; fi
  last="$(sed -n 's/.*"lastAt":"\([0-9TZ:-]*\)".*/\1/p' "$REPORT" 2>/dev/null || true)"
  echo "respaldo: el último que salió bien: ${last:-ninguno, que se sepa}"
  ! grep -qs '"state":"failed"' "$REPORT" || echo "respaldo: el último intento falló. El detalle del diario está en $LOG"
}

case "${1:-}" in
  enable | disable | status) "$@"; exit 0 ;;
esac

# --- A backup ---

partial=""
finish() {
  local code=$?
  [ -z "$partial" ] || rm -rf "$partial"
  if [ "$code" = 0 ]; then report 'done'; else report failed "$REASON"; fi
}
trap finish EXIT
trap 'exit 1' INT TERM

daily=false
if [ "${1:-}" = daily ]; then
  daily=true
  shift
  # Only the last one's: whoever looks into a failure reads this.
  exec > "$LOG" 2>&1
  echo "respaldo: $(date)"
fi

ready || exit 1
age_args=()
for recipient in $recipients; do age_args+=(-r "$recipient"); done
encrypt() { age "${age_args[@]}" -o "$1"; }

REASON=folder
dest="${1:-${BACKUP_DIR:-$(env_value BACKUP_DIR)}}"
dest="${dest:-backups}"
mkdir -p "$dest"
dest="$(cd "$dest" && pwd)"
stamp="$(date +%F)"
# What one that was cut left. Each has its own: an update makes one too.
find "$dest" -maxdepth 1 -name '.*.partial' -mmin +1440 -exec rm -rf {} +
partial="$dest/.$stamp.$$.partial"
mkdir -m 700 "$partial"

running() { [ -n "$(docker compose ps -q postgres 2>/dev/null)" ]; }
# The machine may have just been turned on. The first one, while it's being
# turned on by hand, doesn't wait: whoever does it is told at once.
if $daily && [ -f "$DAILY" ]; then
  for _ in $(seq 1 30); do
    ! running || break
    sleep 10
  done
fi
REASON=docker
if ! said="$(docker info 2>&1 >/dev/null)"; then
  echo "respaldo: no se puede usar Docker: $(tail -n 1 <<< "$said")" >&2
  echo "respaldo: puede estar apagado. Si te acaban de dar permiso para usarlo, hace falta reiniciar la máquina." >&2
  exit 1
fi
REASON=database
if ! running; then
  echo "respaldo: Postgres no está corriendo (docker compose up -d postgres)" >&2
  exit 1
fi

# Full, whatever failed is because of it.
full() { [ "$(df -Pk "$dest" | awk 'END { print $4 }')" -ge 51200 ] || REASON=space; }

# Without the values of the previews' variables (#1162): they go with their
# preview, and no copy outlives it.
docker compose exec -T postgres pg_dump -U ronin -Fc --exclude-table-data=preview_vars ronin | encrypt "$partial/ronin.dump.age" || { full; exit 1; }
REASON=files
docker compose run --rm --no-deps -T --entrypoint tar init -czf - -C /data . | encrypt "$partial/files.tar.gz.age" || { full; exit 1; }
REASON=folder
if [ -f .env ]; then
  encrypt "$partial/env.age" < .env
fi
{
  echo "fecha: $(date -Iseconds)"
  echo "ronin: $(git rev-parse --short HEAD 2>/dev/null || echo desconocido)"
  version="$(grep -s '^RONIN_VERSION=' .env | cut -d= -f2- || true)"
  [ -z "$version" ] || echo "version: $version"
  echo "imagen: $(docker compose images -q ronin 2>/dev/null | head -1)"
} > "$partial/manifest"

rm -rf "${dest:?}/$stamp"
mv "$partial" "$dest/$stamp"
partial=""
echo "respaldo: $dest/$stamp ($(du -sh "$dest/$stamp" | cut -f1))"
prune "$dest"
