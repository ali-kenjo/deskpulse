# Decisions

Decisions taken while building, with the reason. Newest at the bottom of each group.

## Architecture

1. **JSON inside `a{sv}`** for structured data on D-Bus. Typed nested dictionaries would triple the code on
   both sides for no gain; GJS gets `JSON.parse`. Hot data (spectrum bands) stays binary (`ay`).
2. **One daemon subscription per widget**, one broadcast `Snapshot` per tick. The daemon schedules each topic at the
   fastest interval anyone asked for; widgets ignore topics they did not request. Simple, and a widget that goes
   away takes its load with it.
3. **History is recorded while someone is subscribed.** A permanent background sampler would contradict "the daemon
   is idle when nobody listens" (lock screen). Shell restarts keep the history because the daemon stays alive; the
   very first minutes after a fresh login fill in as time passes.
4. **`Spectrum` stays on D-Bus.** At 60 fps with 24–48 bytes of bands per frame the daemon stays below 3 % of one
   core (see `PERFORMANCE.md`), so the fd-passing socket was not needed.
5. **Power state first.** For every GPU the daemon reads `power/runtime_status` before anything else. A GPU that is
   not `active` is reported as *Sleeping, power saving* and neither NVML nor sysfs readings touch it. While the GPU
   is awake and idle, NVML is polled at most every 12 s, because every NVML call resets the kernel's autosuspend
   timer and would otherwise keep the card awake forever. NVML also costs ~21 MB of resident memory and ~10 ms per
   init, so: busy GPU (or open detail view) = persistent handle and a reading every tick; idle GPU = transient handle
   and a reading every ~8 s (a GPU that drives a display or runs PRIME `nvidia` cannot sleep, so it skips the
   12 s sleep back-off). Expensive queries run only for the detail view. A transient handle means
   nvmlInit/nvmlShutdown, never unloading the library: libnvidia-ml leaks an eventfd per load, so it is loaded once
   (`RTLD_NODELETE`) and kept for the life of the process.
6. **PipeWire capture uses passive links** (`node.passive`), runs only while the chosen sink is `running`, is dropped
   after 1.5 s of a non-running sink and after 2 s of digital silence, and is probed for 350 ms every 4 s while the
   sink still reports `running` but only carries silence. Measured with a null sink: the sink goes idle and then
   suspended on its own after playback stops, so the capture never keeps hardware awake.
   **Microphone indicator:** a normal capture stream of a sink monitor shows up in GNOME's volume code as an
   application recording, which lights the microphone indicator. Giving output-monitor streams
   `media.class = Stream/Input/Audio/Internal` hides them from PulseAudio clients (checked: the shell then sees no source
   outputs) while capture keeps working. Real microphone sources keep the normal class on purpose.
7. **Desktop layer** is one `Clutter.Actor` inside `global.window_group`, restacked directly above DING's desktop
   window (found by title `Desktop Icons N` / `@!…` or app id `com.rastersoft.ding`), or above the wallpaper group
   when DING is off. It is re-checked on `restacked`, on map/destroy and 150 ms later, because mutter re-sorts its
   window actors after the signal and DING lowers itself again after being raised.
   `global.get_window_actors()` was empty in the nested headless session, so the code walks the window group.
8. **Workspace-switch animation.** GNOME Shell paints its own per-workspace snapshot above the window group during
   the 250 ms slide. The widgets do not move, but they are covered during the slide. Re-creating them inside the
   shell's private animation group would break across versions, so this is accepted.
9. **Static blur.** The wallpaper is decoded once (off the main thread, quarter resolution), the area under each
   card is box-blurred in a tiny pixel buffer, tinted, written as a small PNG and used as `background-image` of the
   card. `border-radius` clips it. Nothing is blurred per frame. Redo triggers: wallpaper, colour scheme, monitor
   layout, widget size or position. Animated wallpapers (XML slideshows) fall back to a plain translucent tint.
10. **Modal grab for the expanded card.** Esc and "click outside" only reach the shell while it holds input, so an
    expanded widget takes a modal grab (`Main.pushModal`) like a popup menu and releases it on collapse.
11. **Edit mode controls** are chrome inside each card (outline, gear, remove, resize handle) plus a palette panel;
    drag uses a pointer grab on the card. Layouts are stored in GSettings (`layout-json`), keyed by monitor setup.
12. **Soft visualizer designs are rasterised at lower density** (Silk 1/2, Aurora 1/3 per axis) into a small image surface
    and scaled up on paint. Pillars and Halo stay at full density because their edges are crisp.
12b. **Resizing rebuilds the widget** after the drag so its content adapts (graphs appear, layouts switch).
13. **No `NoNewPrivileges` in the systemd unit**, because the optional setup runs `pkexec` (setuid).
14. **Packaging** uses `dpkg-deb` on a staged tree. A debhelper build would need vendored crates for no benefit.
15. **Session modes** include `unlock-dialog` so "pause while locked" is a real option: the widgets unsubscribe on
    the lock screen and the daemon goes idle.

## Product

16. **Thresholds** come from the alert rules (one source for colours and notifications). Temperature limits default
    to the sensor's own `crit` minus 10 °C (90 °C if none); the warning colour starts 10 °C below. Each widget can
    override them.
17. **Serial numbers** are never sent unless the daemon is told so; the extension keeps them off.
18. **Public IP** lookups need an `https://` service URL and are off by default.
19. **Codename table** for CPUs is small and conservative; an unknown model shows no codename.
20. **Channel mode** of RAM is derived from locator names, otherwise from distinct bank locators, and is always
    labelled as worked out, never as fact.
