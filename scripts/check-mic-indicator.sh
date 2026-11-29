#!/bin/bash
# Does monitoring an output turn on GNOME's microphone indicator? (It must not.)
# Runs a headless nested shell, captures a silent null sink's monitor through the daemon and asks the
# shell's own volume code whether it sees an application "recording".
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
INNER=$(mktemp --suffix=.sh)
trap 'rm -f "$INNER"' EXIT
cat > "$INNER" <<'INNER_EOF'
D="gdbus call --session --dest local.deskpulse.Devtools --object-path /local/deskpulse/Devtools --method local.deskpulse.Devtools"
( echo "create-node adapter { factory.name=support.null-audio-sink node.name=deskpulse-test media.class=Audio/Sink object.linger=false audio.position=[FL FR] node.description=Deskpulse-test }"; sleep 40 ) | pw-cli >/dev/null 2>&1 &
sleep 1
TONE=$(mktemp --suffix=.wav)
trap 'rm -f "$TONE"' EXIT
python3 - "$TONE" <<PY
import sys, wave, struct, math
w = wave.open(sys.argv[1], "wb"); w.setnchannels(2); w.setsampwidth(2); w.setframerate(48000)
w.writeframes(b"".join(struct.pack("<hh", int(8000 * math.sin(2 * math.pi * 330 * i / 48000)), 0) for i in range(48000 * 30)))
PY
pw-play --target deskpulse-test "$TONE" &
sleep 1
$D.Eval "(()=>{const d=globalThis.__deskpulse; const w=[...d.layout.widgets.values()].find(x=>x.record.type==='visualizer'); const rec=w.record; const copy={...rec, opts:{...rec.opts, source:'sink:deskpulse-test'}}; d.layout.removeWidget(rec.id,false); d.layout.addWidget(copy); return 'ok'})()" >/dev/null
sleep 6
echo "deskpulse capture node:"; pw-dump | python3 -c "
import json,sys
for o in json.load(sys.stdin):
    p=o.get('info',{}).get('props',{})
    if p.get('node.name')=='deskpulse-visualizer': print('  media.class =', p.get('media.class'), '| stream.capture.sink =', p.get('stream.capture.sink'), '| node.passive =', p.get('node.passive'))
"
$D.Eval "(()=>{const q=Main.panel.statusArea.quickSettings; const vi=q._volumeInput; const outs=vi._control.get_source_outputs().map(o=>o.get_name()+':'+o.get_application_id()); return 'source outputs seen by the shell: ['+outs.join(', ')+'] ; microphone indicator would show: '+vi._showInput})()"
INNER_EOF
HEADLESS=1 MOCK= DEVTOOLS=1 SCRIPT="$INNER" BOOT_WAIT=8 DAEMON="$ROOT/daemon/target/release/deskpulsed" "$ROOT/scripts/dev-shell.sh" 2>&1 | grep -E "^deskpulse capture|^  media|source outputs" || true
