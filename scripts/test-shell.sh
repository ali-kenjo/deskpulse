#!/bin/bash
# Real-input regression tests for the shell extension, in a throw-away headless nested GNOME Shell with
# the daemon's --mock data. Mouse input goes through a virtual pointer device, so hit-testing, grabs and
# the order of signals behave as for a user. Needs gnome-shell; not part of `make test` (CI has none).
#   scripts/test-shell.sh            exit status 0 when every check passed
# What it covers: the gear and remove buttons of a widget in edit mode, adding a widget from the palette
# and removing it again, undo, dragging, the resize handle, and the visualizer recovering when its frame
# loop dies, a frame throws or its "covered" verdict is stale.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
RESULT=$(mktemp)
INNER=$(mktemp --suffix=.sh)
cat > "$INNER" <<'INNER_EOF'
D="gdbus call --session --dest local.deskpulse.Devtools --object-path /local/deskpulse/Devtools --method local.deskpulse.Devtools"
ev() { $D.Eval "$1" | sed "s/^('//; s/',)\$//"; }
click() { $D.Click "$1.0" "$2.0" >/dev/null; sleep 0.9; }
status=0
check() { # name got want
  if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: got '$2', wanted '$3'"; status=1; fi
}
W="globalThis.__deskpulse.layout.widgets"
count() { ev "$W.size"; }
centre() { # widget-id, part (button0|button1|palette:<label>|handle|body)
  ev "(()=>{const d=globalThis.__deskpulse; const id='$1'; let a;
    const part='$2';
    if (part==='button0') a=d.edit._bindings.get(id).chrome.buttons.get_children()[0];
    else if (part==='button1') a=d.edit._bindings.get(id).chrome.buttons.get_children()[1];
    else if (part==='handle') a=d.edit._bindings.get(id).chrome.handle;
    else if (part.startsWith('palette:')) a=d.edit._palette.get_children().find(c=>c.label===part.slice(8));
    else a=$W.get(id).actor;
    const [x,y]=a.get_transformed_position(); const [w,h]=a.get_transformed_size();
    return Math.round(x+w/2)+' '+Math.round(y+(part==='body'?h/2+20:h/2));})()"
}
idof() { ev "[...$W.keys()].find(k=>k.startsWith('$1-'))"; }
sleep 2
if [ -z "$(count)" ]; then
  echo "FAIL  nested gnome-shell did not answer on devtools bus (see ${XDG_RUNTIME_DIR:-/tmp}/deskpulse-dev/shell.log)"
  echo 1 > "$RESULT_FILE"
  exit 1
fi
ev "(()=>{const d=globalThis.__deskpulse; d.prefs.setBool('edit-mode', true); return 'on'})()" >/dev/null; sleep 1.5

CLOCK=$(idof clock)
read -r X Y <<<"$(centre "$CLOCK" button0)"
ev "(()=>{const d=globalThis.__deskpulse; globalThis.__opened=''; d.edit._openPrefs=(id)=>{globalThis.__opened=id}; return 'ok'})()" >/dev/null
click "$X" "$Y"
check "gear button opens the settings of its widget" "$(ev 'globalThis.__opened')" "$CLOCK"

BEFORE=$(count)
read -r X Y <<<"$(centre "$CLOCK" button1)"
click "$X" "$Y"
check "remove button removes the widget" "$(count)" "$((BEFORE-1))"

read -r X Y <<<"$(centre x 'palette:+ CPU')"
click "$X" "$Y"
check "palette adds a widget" "$(count)" "$BEFORE"
NEW=$(ev "[...$W.keys()].pop()")
read -r X Y <<<"$(centre "$NEW" button1)"
click "$X" "$Y"
check "the widget that was just added can be removed" "$(count)" "$((BEFORE-1))"
read -r X Y <<<"$(centre x 'palette:Undo')"
click "$X" "$Y"
check "undo brings it back" "$(count)" "$BEFORE"

RAM=$(idof ram)
read -r X Y <<<"$(centre "$RAM" body)"
POS0=$(ev "$W.get('$RAM').record.x+','+$W.get('$RAM').record.y")
$D.Press "$X.0" "$Y.0" >/dev/null; sleep 0.2
for i in 1 2 3 4 5 6; do $D.Move "$((X-20*i)).0" "$((Y+12*i)).0" >/dev/null; sleep 0.05; done
$D.Release "$((X-120)).0" "$((Y+72)).0" >/dev/null; sleep 0.8
POS1=$(ev "$W.get('$RAM').record.x+','+$W.get('$RAM').record.y")
if [ "$POS0" != "$POS1" ]; then check "dragging moves the widget" ok ok; else check "dragging moves the widget" "$POS1" "something else than $POS0"; fi
check "the drag ended" "$(ev 'globalThis.__deskpulse.edit._dragging')" "false"

W0=$(ev "$W.get('$RAM').record.w")
read -r X Y <<<"$(centre "$RAM" handle)"
$D.Press "$X.0" "$Y.0" >/dev/null; sleep 0.2
for i in 1 2 3 4; do $D.Move "$((X+15*i)).0" "$((Y+10*i)).0" >/dev/null; sleep 0.05; done
$D.Release "$((X+60)).0" "$((Y+40)).0" >/dev/null; sleep 1
W1=$(ev "$W.get('$RAM').record.w")
if [ "$W1" -gt "$W0" ]; then check "the resize handle enlarges the widget" ok ok; else check "the resize handle enlarges the widget" "$W1" "more than $W0"; fi

ev "(()=>{globalThis.__deskpulse.prefs.setBool('edit-mode', false); return 'off'})()" >/dev/null; sleep 2

CPU=$(idof cpu)
check "CPU widget shows CPU model when show-model is enabled" "$(ev "(()=>{const w=$W.get('$CPU'); return w._modelLabel && w._modelLabel.visible && w._modelLabel.text.includes('i5-10300H') ? 'yes' : 'no';})()")" yes
ev "(()=>{const d=globalThis.__deskpulse; const f=d.prefs.readLayout(); const list=f.setups[f.last]; const r=list.find(x=>x.id==='$CPU'); r.opts['show-model']=false; d.prefs.writeLayout(f); return 'ok'})()" >/dev/null; sleep 1
check "CPU widget hides CPU model when show-model is disabled" "$(ev "(()=>{const w=$W.get('$CPU'); return w._modelLabel === null ? 'yes' : 'no';})()")" yes
ev "(()=>{const d=globalThis.__deskpulse; const f=d.prefs.readLayout(); const list=f.setups[f.last]; const r=list.find(x=>x.id==='$CPU'); r.opts['show-model']=true; d.prefs.writeLayout(f); return 'ok'})()" >/dev/null; sleep 1
check "CPU widget restores CPU model when show-model is re-enabled" "$(ev "(()=>{const w=$W.get('$CPU'); return w._modelLabel && w._modelLabel.visible && w._modelLabel.text.includes('i5-10300H') ? 'yes' : 'no';})()")" yes

V="[...$W.values()].find(x=>x.record.type==='visualizer')"
age() { ev "(()=>{const v=$V; return Math.round(GLib.get_monotonic_time()/1000 - v._lastFrameAt)})()"; }
drawing() { local a; a=$(age); if [ "$a" -lt 800 ]; then echo yes; else echo "no (last frame $a ms ago)"; fi; }
check "visualizer is drawing" "$(drawing)" yes
ev "(()=>{const v=$V; GLib.source_remove(v._loopTimer); v._loopTimer=0; return 'x'})()" >/dev/null
sleep 5.5
check "visualizer restarts a frame loop that died" "$(drawing)" yes
ev "(()=>{const v=$V; v._orig=v._design.update.bind(v._design); v._design.update=()=>{throw new Error('test')}; return 'x'})()" >/dev/null
sleep 2
check "visualizer keeps going when a frame throws" "$(drawing)" yes
ev "(()=>{const v=$V; v._design.update=v._orig; return 'x'})()" >/dev/null
ev "(()=>{const v=$V; v._covered=true; v.stopLoop(); return 'x'})()" >/dev/null
sleep 3.5
check "visualizer recovers from a stale 'covered' verdict" "$(drawing)" yes
echo "$status" > "$RESULT_FILE"
INNER_EOF
export RESULT_FILE="$RESULT"
HEADLESS=1 MOCK=1 DEVTOOLS=1 SCRIPT="$INNER" BOOT_WAIT=9 "$ROOT/scripts/dev-shell.sh" 2>&1 | awk '/^(ok|FAIL)/' || true
STATUS=$(cat "$RESULT" 2>/dev/null || echo 1)
rm -f "$RESULT" "$INNER"
if [ "$STATUS" = 0 ]; then echo "all shell checks passed"; else echo "shell checks FAILED"; fi
exit "$STATUS"
