#!/bin/bash
# Enable and disable the extension 20 times in a nested shell; the log must stay free of errors and leaks.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
INNER=$(mktemp --suffix=.sh)
trap 'rm -f "$INNER"' EXIT
cat > "$INNER" <<'INNER_EOF'
D="gdbus call --session --dest local.deskpulse.Devtools --object-path /local/deskpulse/Devtools --method local.deskpulse.Devtools"
ev() { $D.Eval "$1" | sed "s/^('//; s/',)\$//"; }
U=deskpulse@ali-kenjo.github.io
sleep 4
for i in $(seq 1 20); do
  ev "(()=>{Main.extensionManager.disableExtension('$U'); return 'off'})()" >/dev/null; sleep 0.6
  N=$(ev "(()=>{return global.window_group.get_children().filter(c=>c.name==='deskpulse-layer').length})()")
  [ "$N" = "0" ] || echo "LEAK: layer still present after disable $i ($N)"
  ev "(()=>{Main.extensionManager.enableExtension('$U'); return 'on'})()" >/dev/null; sleep 1.2
done
echo "layers: $(ev "(()=>{return global.window_group.get_children().filter(c=>c.name==='deskpulse-layer').length})()") widgets: $(ev "(()=>{return globalThis.__deskpulse.layout.widgets.size})()")"
INNER_EOF
HEADLESS=1 MOCK=1 DEVTOOLS=1 SCRIPT="$INNER" BOOT_WAIT=8 "$ROOT/scripts/dev-shell.sh" 2>&1 | grep -E "^layers|^LEAK" || true
echo "--- shell log lines about the extension:"
sed 's/\x1b\[[0-9;]*m//g' "${XDG_RUNTIME_DIR:-/tmp}/deskpulse-dev/shell.log" | grep -iE "deskpulse" | grep -v "Timelines with detached" | head -10 || true
