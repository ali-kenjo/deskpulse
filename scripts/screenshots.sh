#!/bin/bash
# README screenshots and the designs GIF, recorded in a headless nested shell with the daemon's --mock data.
#   scripts/screenshots.sh            (needs ImageMagick: convert)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="$ROOT/docs/screenshots"
mkdir -p "$OUT"
INNER=$(mktemp --suffix=.sh)
trap 'rm -f "$INNER"' EXIT
cat > "$INNER" <<'INNER_EOF'
D="gdbus call --session --dest local.deskpulse.Devtools --object-path /local/deskpulse/Devtools --method local.deskpulse.Devtools"
shot() { $D.Screenshot "$1" >/dev/null; sleep 1.0; }
ev() { $D.Eval "$1" | sed "s/^('//; s/',)\$//"; }
viz() { ev "(()=>{const d=globalThis.__deskpulse; const w=[...d.layout.widgets.values()].find(x=>x.record.type==='visualizer'); const rec=w.record; const copy={...rec, w:$3, h:$4, opts:{...rec.opts, design:'$1', variant:'$2', 'color-mode':'${5:-accent}'}}; d.layout.removeWidget(rec.id,false); d.layout.addWidget(copy); d.edit.sync(); return 'ok'})()" >/dev/null; }
sleep 3
# dismiss the first-run notification so it does not cover the widgets
ev "(()=>{Main.messageTray.getSources().forEach(s=>s.destroy()); return 'ok'})()" >/dev/null
sleep 1
viz pillars rise 328 144; sleep 2
shot "$OUT/desktop.png"
ev "(()=>{globalThis.__deskpulse.prefs.setBool('edit-mode', true); return 'e'})()" >/dev/null; sleep 1.5
shot "$OUT/edit-mode.png"
ev "(()=>{globalThis.__deskpulse.prefs.setBool('edit-mode', false); return 'e'})()" >/dev/null; sleep 1
ev "(()=>{const d=globalThis.__deskpulse; for(const w of d.layout.widgets.values()) if(w.record.type==='cpu') d.edit.expand(w); return 'x'})()" >/dev/null; sleep 2
shot "$OUT/cpu-expanded.png"
ev "(()=>{const d=globalThis.__deskpulse; for(const w of d.layout.widgets.values()) d.edit.collapse(w); return 'x'})()" >/dev/null; sleep 1
# the GIF: every design, 5 frames each
FR=$(mktemp -d)
trap 'rm -rf "$FR"' EXIT
n=0
for spec in "pillars rise 328 144 accent" "pillars led 328 144 spectrum" "silk single 328 144 accent" "silk stereo 328 144 spectrum" "halo spokes 328 144 album" "aurora card 328 144 accent"; do
  viz $spec; sleep 1.5
  for i in 1 2 3 4; do n=$((n+1)); shot "$FR/f$(printf %03d $n).png"; done
done
R=$(ev "(()=>{const w=[...globalThis.__deskpulse.layout.widgets.values()].find(x=>x.record.type==='visualizer'); return Math.round(w.actor.x)+' '+Math.round(w.actor.y)+' '+Math.round(w.actor.width*w.scale)+' '+Math.round(w.actor.height*w.scale)})()")
set -- $R
convert "$FR"/f*.png -crop "${3}x${4}+${1}+${2}" +repage -set delay 28 -loop 0 -layers Optimize "$OUT/designs.gif"
echo "wrote $OUT"
INNER_EOF
export OUT
WALLPAPER="${WALLPAPER:-}" HEADLESS=1 MOCK=1 DEVTOOLS=1 SCRIPT="$INNER" BOOT_WAIT=8 "$ROOT/scripts/dev-shell.sh" 2>&1 | grep -E "^wrote" || true
ls -la "$OUT"
