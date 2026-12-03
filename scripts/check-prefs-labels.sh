#!/bin/bash
# Opens the real settings window off-screen (English and German) and fails when a row or label shows no text.
# Needs a display for GTK; without one it says so and exits 0 (CI has none). Run after `make build locale`.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
if [ -z "${WAYLAND_DISPLAY:-}" ] && [ -z "${DISPLAY:-}" ]; then
  echo "check-prefs-labels: no display, skipped"
  exit 0
fi
run() { # LANGUAGE LC_ALL
  # Private bus (no service files, so no daemon is activated) and in-memory settings: nothing real is touched.
  dbus-run-session --config-file="$ROOT/daemon/tests/dbus/session.conf" -- \
    env GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$ROOT/extension/schemas" LANGUAGE="$1" LC_ALL="$2" \
    gjs -m "$ROOT/extension/tests/prefs-labels.js"
}
run en C.UTF-8
if locale -a 2>/dev/null | /usr/bin/grep -qi '^de_DE\.utf-\?8$'; then
  run de de_DE.UTF-8
else
  echo "check-prefs-labels: locale de_DE.UTF-8 not installed, German run skipped"
fi
