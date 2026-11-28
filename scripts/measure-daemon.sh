#!/bin/bash
# Measure deskpulsed's CPU, memory and context switches over a window on a private bus.
#   scripts/measure-daemon.sh idle|audio [seconds]
# "audio" needs a PipeWire null sink named deskpulse-test (the script creates and removes it) and plays a tone into it.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
MODE=${1:-idle}
SECS=${2:-60}
BIN=${BIN:-$ROOT/daemon/target/release/deskpulsed}
export MODE SECS BIN ROOT
exec dbus-run-session -- bash -c '
set -euo pipefail
"$BIN" 2>/dev/null &
DPID=$!
sleep 1.5
if [ "$MODE" = audio ]; then
  ( echo "create-node adapter { factory.name=support.null-audio-sink node.name=deskpulse-test media.class=Audio/Sink object.linger=false audio.position=[FL FR] node.description=Deskpulse-test }"; sleep $((SECS + 25)) ) | pw-cli >/dev/null 2>&1 &
  sleep 1
  TONE=$(mktemp --suffix=.wav)
  python3 - "$TONE" "$((SECS + 20))" <<PY
import sys, wave, struct, math
w = wave.open(sys.argv[1], "wb"); w.setnchannels(2); w.setsampwidth(2); w.setframerate(48000)
n = 48000 * int(sys.argv[2])
w.writeframes(b"".join(struct.pack("<hh", int(9000 * math.sin(2 * math.pi * 220 * i / 48000) * (0.6 + 0.4 * math.sin(i / 9000))), int(9000 * math.sin(2 * math.pi * 440 * i / 48000))) for i in range(0, n, 1)))
PY
  pw-play --target deskpulse-test "$TONE" &
  sleep 1
  ARGS="net deskpulse-test"
  SRC=sink:deskpulse-test
  cd "$ROOT" && EXPANDED=0 BANDS=48 FPS=60 gjs -m scripts/dbus-client.js $((SECS + 12)) "," "$SRC" >/dev/null 2>&1 &
else
  cd "$ROOT" && EXPANDED=0 gjs -m scripts/dbus-client.js $((SECS + 12)) cpu,ram,gpu,net >/dev/null 2>&1 &
fi
sleep 6
echo "--- $MODE, ${SECS}s window, pid $DPID"
pidstat -u -r -w -h -p "$DPID" "$SECS" 1 | tail -4
grep -E "VmRSS|VmHWM|Threads" /proc/$DPID/status
kill $DPID 2>/dev/null || true
'
