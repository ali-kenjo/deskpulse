# Performance and power

Measured on the author's laptop (i5-10300H, GTX 1660 Ti Max-Q + UHD 630, 16 GB, Ubuntu 26.04.1, GNOME Shell 50.1),
60-second windows with `pidstat`. Scripts: `scripts/measure-daemon.sh`, `scripts/measure-shell.sh`.

## Budgets (SPEC §9)

| Budget | Result | Status |
|---|---|---|
| **No audio**, six widgets, 1 s polling: daemon ≤ 0.5 % of one core | **0.42 %** (0.08 user + 0.34 system) over 90 s | met |
| Same: daemon ≤ 25 MB RSS | **16.6 MB** average; 11 MB without the NVIDIA driver. NVML itself costs ~21 MB while initialised, so the handle is open only while the GPU is busy or its detail view is open (peak 33 MB during a poll) | met (average), see note |
| **Visualizer at 60 fps** (48 stereo bands): daemon ≤ 3 % of one core | **0.67 %** (0.95 % in the nested run) | met |
| Visualizer: gnome-shell gains ≤ 3 % CPU, no dropped frames | **not met yet on the real desktop**: with Bluetooth music playing and all six widgets, gnome-shell used 13–35 % against 8 % with the extension off (noisy: other apps were running). The Pillars drawing was made cheaper (flat fills) and a guard now drops the visualizer to 30 fps when a frame takes more than 5 ms to draw. Needs a clean re-measurement after reinstalling. Nested-shell numbers below are software-rendered | open: default frame cap is now **30 fps** (60 is opt-in); a 30 fps cap runs on its own timer, because skipping frames inside a Clutter timeline made gnome-shell spin at ~95 % CPU |
| On battery: polling slows, visualizer capped at 30 fps | implemented (`poll_mode = auto`, battery factor in `Config::effective_interval_ms`; `fps` capped to 30 on battery and when animations are off); verified by unit tests, not yet on battery | open |
| Locked or blanked screen: no wakeups from the extension, daemon idle | implemented (widgets unsubscribe, daemon has no timers when nobody listens; integration test `the_daemon_goes_idle_when_its_only_subscriber_leaves`). Wakeup counts with `powertop` not measured yet | open |
| dGPU stays `suspended` for 10 minutes | **cannot be tested on this laptop**: with the HDMI monitor unplugged the GTX 1660 Ti still never suspends. `runtime_suspended_time` is 0 after 7 h of uptime and the driver reports `Runtime D3 status: Not supported` (HP platform without the needed power resources; `NVreg_DynamicPowerManagement=0x02` is set but has no effect), and gnome-shell itself holds the device. The daemon holds no NVIDIA device file open between polls. The "Sleeping" path is covered by fixture tests only | not testable here |

### Measured on the real desktop (music playing through the default output, six widgets)

| Visualizer cap | gnome-shell, extension on | extension off | cost |
|---|---|---|---|
| 60 fps (Pillars) | 27.5 % | 4.3 % | ≈ +23 % |
| 30 fps (Pillars, new default) | 17.6 % | 4.6 % | ≈ +13 % |
| no audio (widgets only) | 7.5–8.2 % | 4.4 % | ≈ +3.5 % |

So the 3 % budget is **not met** while music plays: about 4 ms of shell time per frame, of which the Cairo drawing is
roughly 1 ms; the rest is texture upload and compositing, which St does not let us avoid. Card styling (shadow, rounding,
blurred background) is worth about 1 %. Settings → Sound offers 15 fps for a lighter load; Halo draws in 0.3 ms per frame.

## What was done to get there

* **NVML is expensive** on laptop GPUs (`throttle_reasons` alone takes ~30 ms, `power_usage` ~7 ms). The compact view
  needs only utilisation, temperature, VRAM, clock and P-state; everything else (encoder, decoder, throttle reasons,
  power, fan, PCIe, processes) is queried only while the detail view is open, and limits that never change are cached
  for a minute. An idle GPU is polled every ~8 s with a transient handle; a busy one every tick with a persistent handle.
  Before: 5.0 % of a core. After: 0.42 %.
* NetworkManager properties are fetched with one `GetAll` per object instead of one call per property (about half the
  round trips) and refreshed every 10 s (4 s while the details are open).
* Visualizer drawing: no per-frame group surfaces or wide strokes; Silk and Aurora are rasterised at half and one third
  density and scaled up when painted; glows are flat translucent copies.

## Visualizer in a nested shell (software rendering, upper bound)

Percent of one core over 20 s, size L (360 × 360), real daemon, 60 fps, a tone played into a silent PipeWire null sink.
The empty-draw floor (card painting, surface upload and compositing by llvmpipe) is **8.3 %** of that.

| Design | gnome-shell | deskpulsed |
|---|---|---|
| Pillars (Rise) | 14.7 % | 1.0 % |
| Silk | 19.8 % | 1.1 % |
| Halo (Spokes) | 9.9 % | 1.0 % |
| Aurora (card) | 23.3 % | 1.1 % |
| Aurora edge strip, 1600 px wide | 24.3 % | 0.9 % |

With a real GPU the compositing part is far cheaper; the Cairo part (the numbers above minus the floor) is the same and
is what is left to improve if the 3 % budget is missed on the real desktop. The acceptance run will measure it.

## Audio and the sink

* Output monitoring uses a **passive** capture stream and only runs while the sink is `running`. Verified with a
  PipeWire null sink: sink `running` during playback, `idle` after, `suspended` ~7 s later; the capture node is gone
  1.5 s after the sink stops, so it never keeps the sink or the hardware awake.
* The capture stream has `media.class = Stream/Input/Audio/Internal`. With the normal class, GNOME's volume code lists
  the stream as an application recording and the **microphone indicator lights up**; with the internal class it does
  not (checked with `scripts/check-mic-indicator.sh`). Real microphone sources still use the normal class.
