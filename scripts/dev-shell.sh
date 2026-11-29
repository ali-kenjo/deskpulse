#!/bin/bash
# Run a throw-away nested GNOME Shell (own session bus, own settings) with Deskpulse enabled.
#   scripts/dev-shell.sh            nested window (needs /usr/libexec/mutter-devkit from mutter-dev-bin)
#   HEADLESS=1 scripts/dev-shell.sh headless virtual monitor (no window; used by the tests)
#   MOCK=1 scripts/dev-shell.sh     daemon serves synthetic data
#   DEVTOOLS=1 …                    also load the dev-only screenshot extension
#   EXTRA_EXTENSIONS="a@b c@d" …    enable more extensions (for example ding@rastersoft.com)
#   SCRIPT=file.sh …                run a script inside the session instead of waiting
# Nothing here touches your real session: settings use the keyfile backend in a temp directory.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEV=${DEV:-${XDG_RUNTIME_DIR:-/tmp}/deskpulse-dev}
UUID=deskpulse@ali-kenjo.github.io
rm -rf "$DEV"; mkdir -p "$DEV"/{data,config,cache,state}
mkdir -p "$DEV/data/gnome-shell/extensions/$UUID"
cp -r "$ROOT"/extension/build/. "$DEV/data/gnome-shell/extensions/$UUID/"
cp "$ROOT/extension/metadata.json" "$ROOT/extension/stylesheet.css" "$DEV/data/gnome-shell/extensions/$UUID/"
mkdir -p "$DEV/data/gnome-shell/extensions/$UUID/schemas"
cp "$ROOT"/extension/schemas/* "$DEV/data/gnome-shell/extensions/$UUID/schemas/"
if [ "${DEVTOOLS:-0}" = 1 ]; then
  mkdir -p "$DEV/data/gnome-shell/extensions/devtools@deskpulse.local"
  cp "$ROOT"/scripts/devtools/* "$DEV/data/gnome-shell/extensions/devtools@deskpulse.local/"
fi
mkdir -p "$DEV/Desktop" && touch "$DEV/Desktop/example.txt" "$DEV/Desktop/notes.md"
printf 'XDG_DESKTOP_DIR="%s/Desktop"\n' "$DEV" > "$DEV/config/user-dirs.dirs"
export XDG_DATA_HOME=$DEV/data XDG_CONFIG_HOME=$DEV/config XDG_CACHE_HOME=$DEV/cache XDG_STATE_HOME=$DEV/state
export GSETTINGS_BACKEND=keyfile
# Strip Snap-injected GTK/GIO/GSettings overrides (e.g. from VS Code Snap terminals) that break host gnome-shell.
if [ -n "${XDG_DATA_DIRS_VSCODE_SNAP_ORIG:-}" ]; then export XDG_DATA_DIRS="$XDG_DATA_DIRS_VSCODE_SNAP_ORIG"; fi
for v in GSETTINGS_SCHEMA_DIR GIO_MODULE_DIR GDK_PIXBUF_MODULEDIR GDK_PIXBUF_MODULE_FILE GTK_EXE_PREFIX GTK_IM_MODULE_FILE GTK_PATH LOCPATH; do
  case "${!v:-}" in
    */snap/*) unset "$v" ;;
  esac
done
export DESKPULSE_DEV=1
export DESKPULSE_DEV_DIR=$DEV
DAEMON=${DAEMON:-$ROOT/daemon/target/${PROFILE:-release}/deskpulsed}
SHELL_ARGS=(--wayland)
if [ "${HEADLESS:-0}" = 1 ]; then SHELL_ARGS=(--headless --wayland --no-x11 --virtual-monitor "${MONITOR:-1600x1000}"); else SHELL_ARGS=(--devkit --wayland); fi
inner() {
  EXT="['$UUID'"
  [ "${DEVTOOLS:-0}" = 1 ] && EXT="$EXT, 'devtools@deskpulse.local'"
  # EXTRA_EXTENSIONS="ding@rastersoft.com ubuntu-dock@ubuntu.com" tests alongside other extensions.
  for e in ${EXTRA_EXTENSIONS:-}; do EXT="$EXT, '$e'"; done
  EXT="$EXT]"
  gsettings set org.gnome.shell enabled-extensions "$EXT"
  gsettings set org.gnome.shell disable-user-extensions false
  gsettings set org.gnome.desktop.interface color-scheme "${SCHEME:-prefer-dark}"
  [ -n "${WALLPAPER:-}" ] && gsettings set org.gnome.desktop.background picture-uri "file://$WALLPAPER" && gsettings set org.gnome.desktop.background picture-uri-dark "file://$WALLPAPER"
  # Make the daemon's per-user paths private too.
  if [ "${MOCK:-0}" = 1 ]; then "$DAEMON" --mock -v 2>"$DEV/daemon.log" & else "$DAEMON" -v 2>"$DEV/daemon.log" & fi
  DPID=$!
  sleep 0.5
  gnome-shell "${SHELL_ARGS[@]}" >"$DEV/shell.log" 2>&1 &
  SPID=$!
  if [ -n "${SCRIPT:-}" ]; then
    sleep "${BOOT_WAIT:-6}"
    bash "$SCRIPT" || true
    kill $SPID $DPID 2>/dev/null || true
  else
    wait $SPID || true
    kill $DPID 2>/dev/null || true
  fi
}
export -f inner
export UUID DEV DAEMON ROOT
export SHELL_ARGS_STR="${SHELL_ARGS[*]}"
exec dbus-run-session -- bash -c 'SHELL_ARGS=($SHELL_ARGS_STR); '"$(declare -f inner)"'; inner'
