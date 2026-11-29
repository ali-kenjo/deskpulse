#!/bin/bash
# CPU cost of the visualizer in a headless nested shell (software rendering, so an upper bound).
#   scripts/measure-shell.sh [seconds-per-case]
# Runs the real daemon, a silent PipeWire null sink and a looping tone, switches the visualizer through
# every design and reports gnome-shell's and the daemon's CPU for each.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
export SECS=${1:-20} ROOT
INNER=$(mktemp --suffix=.sh)
trap 'rm -f "$INNER"' EXIT
cat > "$INNER" <<'INNER_EOF'
D="gdbus call --session --dest local.deskpulse.Devtools --object-path /local/deskpulse/Devtools --method local.deskpulse.Devtools"
ev() { $D.Eval "$1" >/dev/null; }
SPID=$(pgrep -n -f "gnome-shell --headless")
DPID=$(pgrep -n -x deskpulsed)
( echo "create-node adapter { factory.name=support.null-audio-sink node.name=deskpulse-test media.class=Audio/Sink object.linger=false audio.position=[FL FR] node.description=Deskpulse-test }"; sleep $((SECS * 12 + 30)) ) | pw-cli >/dev/null 2>&1 &
sleep 1
TONE=$(mktemp --suffix=.wav)
trap 'rm -f "$TONE"' EXIT
python3 - "$TONE" "$((SECS * 12 + 20))" <<PY
import sys, wave, struct, math
w = wave.open(sys.argv[1], "wb"); w.setnchannels(2); w.setsampwidth(2); w.setframerate(48000)
n = 48000 * int(sys.argv[2])
w.writeframes(b"".join(struct.pack("<hh", int(9000 * math.sin(2 * math.pi * 220 * i / 48000) * (0.6 + 0.4 * math.sin(i / 7000))), int(7000 * math.sin(2 * math.pi * 1320 * i / 48000))) for i in range(n)))
PY
pw-play --target deskpulse-test "$TONE" &
set_viz() { # design variant w h
  ev "(()=>{const d=globalThis.__deskpulse; const w=[...d.layout.widgets.values()].find(x=>x.record.type==='visualizer'); const rec=w.record; const copy={...rec, w:$3, h:$4, opts:{...rec.opts, design:'$1', variant:'$2', source:'sink:deskpulse-test', fps:${FPS:-60}}}; d.layout.removeWidget(rec.id,false); d.layout.addWidget(copy); return 'ok'})()"
}
measure() {
  sleep 3
  S=$(pidstat -u -h -p "$SPID,$DPID" "$SECS" 1 | awk '/gnome-shell|deskpulsed/ {printf "%s %s%%  ", $NF, $8}')
  E=$($D.Eval "(()=>{const w=[...globalThis.__deskpulse.layout.widgets.values()].find(x=>x.record.type==='visualizer'); return 'draw ' + w._drawMsEma.toFixed(2) + ' ms/frame, guard=' + w._guardCap})()" | sed "s/^('//; s/',)\$//")
  echo "$1: $S  [$E]"
}
sleep 2
echo "case: gnome-shell (nested, software rendering) and deskpulsed, percent of one core over ${SECS}s"
ev "(()=>{const d=globalThis.__deskpulse; for(const w of [...d.layout.widgets.values()]) if(w.record.type!=='visualizer') d.layout.removeWidget(w.record.id,false); return 'ok'})()"
if [ -n "${PROBE_STYLE:-}" ]; then
  set_viz pillars rise 360 360
  measure "full card style, pillars L"
  ev "(()=>{const w=[...globalThis.__deskpulse.layout.widgets.values()].find(x=>x.record.type==='visualizer'); w.actor.set_style('border-radius: 20px; border: 1px solid rgba(255,255,255,0.16); background-image: ' + (w.actor.get_style().match(/background-image:[^;]*;/)||[''])[0].replace('background-image:','').trim()); return 'ok'})()"
  measure "no shadow, pillars L"
  ev "(()=>{const w=[...globalThis.__deskpulse.layout.widgets.values()].find(x=>x.record.type==='visualizer'); w.actor.set_style('border-radius: 20px; background-color: rgba(20,20,26,0.7);'); return 'ok'})()"
  measure "flat color only, pillars L"
  ev "(()=>{const w=[...globalThis.__deskpulse.layout.widgets.values()].find(x=>x.record.type==='visualizer'); w.actor.set_style('background-color: rgba(20,20,26,0.7);'); return 'ok'})()"
  measure "square flat color, pillars L"
  exit 0
fi
if [ -n "${PROBE_REDIRECT:-}" ]; then
  set_viz pillars rise 360 360
  measure "plain cards, pillars L"
  ev "(()=>{const C=imports.gi.Clutter; return 'x'})()"
  ev "(()=>{for(const w of globalThis.__deskpulse.layout.widgets.values()) w.actor.set_offscreen_redirect(1); return 'ok'})()"
  measure "offscreen-redirected cards, pillars L"
  exit 0
fi
if [ -n "${PROBE_FLOOR:-}" ]; then
  # Floor test: the same widget with the design's draw() replaced by nothing.
  set_viz pillars rise 360 360
  ev "(()=>{const w=[...globalThis.__deskpulse.layout.widgets.values()].find(x=>x.record.type==='visualizer'); w._design.draw=()=>{}; return 'ok'})()"
  measure "pillars L, empty draw (floor)"
  exit 0
fi
if [ -z "${ONLY_AURORA:-}" ]; then
set_viz pillars rise 360 360;   measure "pillars L"
set_viz silk single 360 360;    measure "silk L"
set_viz halo spokes 360 360;    measure "halo L"
fi
set_viz aurora card 360 360;    measure "aurora L"
set_viz aurora edge 1600 120;   measure "aurora edge strip, full monitor width"
INNER_EOF
export INNER
WALLPAPER="${WALLPAPER:-}" HEADLESS=1 DEVTOOLS=1 SCRIPT="$INNER" BOOT_WAIT=8 "$ROOT/scripts/dev-shell.sh" 2>&1 | grep -E "^case|L:|edge strip|floor" || true
