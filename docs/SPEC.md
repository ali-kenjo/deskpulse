# Build prompt: "Deskpulse", desktop widgets for Ubuntu 26.04 (GNOME 50, Wayland)

Copy this file into the repo as `docs/SPEC.md` and treat it as the source of truth.

## 0. Identity (change here to rename)

| Item | Value |
|---|---|
| Product name | Deskpulse (working name) |
| Author / copyright | Ali Kenjo, GitHub `ali-kenjo` |
| Repo | `github.com/ali-kenjo/deskpulse` |
| App ID | `io.github.ali_kenjo.Deskpulse` |
| D-Bus | bus name `io.github.ali_kenjo.Deskpulse1`, object path `/io/github/ali_kenjo/Deskpulse1` |
| Extension UUID | `deskpulse@ali-kenjo.github.io` |
| GSettings schema | `org.gnome.shell.extensions.deskpulse` |
| License | GPL-3.0-or-later |

Keep these values in one constants file per component, so renaming takes one edit per component.

## 1. Your role and how to work

You are a senior Linux desktop engineer (Rust, GNOME Shell/GJS, PipeWire, D-Bus). You have shell access to an empty folder on my laptop. Build a complete, polished product that is ready to publish. It is not an MVP or a prototype: every feature in this document ships and works.

1. **Probe the machine first.** Before you write any code, collect the raw output below into `docs/PROBE.md`. Later, use it as test fixtures. Add anything else you need.
   - Session and shell: `gnome-shell --version`, `echo $XDG_SESSION_TYPE`, `uname -r`, `gnome-extensions list --enabled`
   - CPU: `lscpu -J`, `head -30 /proc/cpuinfo`, the name of every hwmon (`for h in /sys/class/hwmon/hwmon*; do echo "$h $(cat $h/name)"; done`), `ls /sys/class/thermal /sys/class/powercap`, `cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor`
   - GPU: `lspci -nnk | grep -EA3 'VGA|3D|Display'`. Read the NVIDIA device's `power/runtime_status` **before** anything touches the GPU. Then run `nvidia-smi -q`, `prime-select query`, `ls /sys/class/drm`
   - RAM: `udevadm info /sys/devices/virtual/dmi/id | grep MEMORY_`
   - Audio: `wpctl status`, `pactl info`
   - Network: `nmcli -t device`, `cat /proc/sys/net/ipv4/ping_group_range`
   - Look: `gsettings get` for `org.gnome.desktop.background picture-uri` and `picture-uri-dark`, and for `org.gnome.desktop.interface accent-color`, `color-scheme` and `clock-format`
2. **Stop once, at a single checkpoint.** Send me one message containing: the architecture you will build (confirm §4, or explain why you deviate), the repo tree, the exact `apt install` line I need to run, and any questions that truly block you. Wait for my OK. After that, build everything to the end without stopping for small decisions. Record those decisions in `docs/DECISIONS.md`.
3. **Never run sudo or pkexec yourself.** When something needs root (installing packages, installing the .deb), print the exact command and wait for me.
4. **No placeholders.** Shipped code has no stubs, no TODOs, no "coming soon", no fake data and no disabled buttons. Mock data exists only behind the developer flag `--mock`.
5. **Git.** Run `git init` and commit at each milestone in §11 with conventional-commit messages.
6. **Notes for future sessions.** Maintain `AGENTS.md` (architecture summary, build/test/run/debug commands, gotchas). Point your tool's own instruction file at it (for example, a `CLAUDE.md` containing `@AGENTS.md`), so any coding tool can pick the work up later.
7. **Read current docs before coding against an API:** gjs.guide (extension anatomy, the porting guides for GNOME 49 and 50, review guidelines), the GNOME Shell 50 source for any internal API you touch, and the current docs of every crate you use.

## 2. Product

Deskpulse puts widgets on the desktop. They sit on the wallpaper, behind all windows, on every workspace, the way Rainmeter does on Windows, but native to GNOME 50 on Wayland.

There are six widget types: **CPU, RAM, GPU, Time & Date, Sound visualizer, Network.** Any widget type can be added more than once, for example two visualizers in different styles.

The app is published on GitHub, so it must work on any x86_64 machine running Ubuntu 26.04 LTS (GNOME 50). That includes Intel or AMD CPUs, Intel, AMD or NVIDIA GPUs, hybrid-graphics laptops, desktops without a battery, and machines on Wi-Fi or Ethernet.

My laptop is the main test machine:
- Ubuntu 26.04.1 LTS
- Intel Core i5-10300H (4 cores / 8 threads)
- NVIDIA GTX 1660 Ti Max-Q 6 GB plus Intel UHD 630 (PRIME hybrid graphics)
- 16 GB RAM, NVMe drive
- Ubuntu's default extensions are on: Desktop Icons NG ("DING"), Ubuntu Dock, AppIndicators, Tiling Assistant

## 3. Hard constraints

1. **Wayland only.** Ubuntu 26.04 has no Xorg session. On GNOME, an ordinary app window cannot pin itself to the desktop or choose its own position. So the widgets are drawn by a **GNOME Shell extension**. No Conky, X11 or XWayland tricks.
2. **Never stall gnome-shell.** The extension only draws and handles input. Shell code does no synchronous file I/O, starts no subprocess on every tick, and does no heavy math. All data collection and audio processing run in a separate **backend daemon**.
3. **Go easy on the battery.** Meet the budgets in §9. Never wake the NVIDIA dGPU. Never keep the audio device awake. Poll more slowly on battery. Go idle when the screen is locked.
4. **Degrade gracefully.** Every sensor is optional. Missing data shows "Not available" with the reason and a hint on how to fix it. It never shows an error and never crashes. A capability report lists everything that was detected.
5. **No root at runtime.** Optional features that need root are opt-in, documented and reversible, and go through pkexec.
6. **Privacy.** No telemetry. The app makes no network requests except two: the public-IP lookup (off by default) and album-art URLs supplied by media players (can be switched off).
7. **Work with DING.** Existing desktop-widget extensions tell users to turn off Desktop Icons before moving widgets, because DING's desktop window lies over the wallpaper and catches the mouse. Deskpulse must stay visible and fully interactive with DING both on and off.
8. Respect the work area (top bar, Ubuntu Dock), multiple monitors, fractional scaling and HiDPI.
9. The UI is in English and ready for translation (gettext). Numbers, dates and times follow the system locale.

## 4. Architecture

### 4.1 Backend daemon `deskpulsed` (Rust, stable toolchain)
- Runs as a systemd **user** service, D-Bus-activated on the session bus, with `Restart=on-failure`.
- Suggested crates (check current versions): `zbus`, `tokio`, `nvml-wrapper`, `pipewire`, `realfft`, `rusqlite` (bundled), `serde`, `tracing` and `tracing-journald`. `nvml-wrapper` loads libnvidia-ml at runtime, and the daemon must run fine on machines without the NVIDIA driver.
- **Subscriptions:** the extension subscribes to topics, each with an interval, and the daemon polls only what someone has subscribed to.
  - Expensive topics (process lists, per-process GPU use, the memory-details fallback) run only while an expanded view needs them.
  - On battery (UPower `OnBattery`), polling slows down automatically.
  - When the last subscriber leaves, the daemon goes idle. This happens on the lock screen, because GNOME Shell disables extensions there.
- **History:** ring buffers per metric, at 1-second resolution for the last hour and 1-minute resolution for the last 24 hours. Graphs are therefore full straight after login or a shell restart.
- **D-Bus API** `io.github.ali_kenjo.Deskpulse1`: give it a version number, ship the introspection XML, and document it in `docs/DBUS_API.md`. At minimum:
  - Methods:
    - `GetStaticInfo() → a{sv}`
    - `GetCapabilities() → a{sv}`: for each feature, whether it is available, why not, and a hint
    - `Subscribe(a{sv}) → s` and `Unsubscribe(s)`
    - `GetHistory(s metric, u seconds) → a(xd)`
    - `ListAudioDevices() → aa{sv}`
    - `MediaControl(s player, s action)`
    - `ResetUsage(s scope)`
    - `RunPrivilegedSetup(s action)`
  - Signals:
    - `Snapshot(a{sv})`: one batched signal per tick
    - `Spectrum(s subscription, ay bands, ay right, a{sv} levels)`: sent only while audio plays. `right` holds the right channel's bands when stereo is on, and is empty otherwise. `levels` holds `bass`, `lowMid`, `highMid`, `treble`, `rms`, `peak` and `beat` (see §5.5).
    - `MediaChanged(a{sv})`, `Alert(a{sv})`, `CapabilitiesChanged()`
  - Audio: each source gets one capture and one FFT, shared by every widget that uses it. Bands are computed separately for each subscription.
  - If profiling shows that sending `Spectrum` over D-Bus at 60 fps costs too much, move it to a Unix socket handed over by fd passing, and record why in `docs/DECISIONS.md`.
- **Developer flags:**
  - `--probe`: print the capability report
  - `--dump`: print one JSON snapshot
  - `--sysroot DIR`: read /proc and /sys from a fixture tree
  - `--mock`: replay recorded data, for UI work and screenshots

### 4.2 GNOME Shell extension `deskpulse@ali-kenjo.github.io`
- **Language and build:** TypeScript, compiled by `tsc` into readable ES-module JavaScript.
  - Typed with the `@girs/*` packages, which now use camelCase.
  - ESLint must pass with no warnings.
  - `shell-version: ["50"]`.
  - Put every use of private or internal shell APIs in one module, `shellCompat.ts`, so porting to a future GNOME version stays small.
- **Talking to the daemon:** use `Gio.DBusProxy`. Survive daemon restarts: watch the name owner, subscribe again and fetch history again.
- **Desktop layer:** study how *Desktop Widgets (azclock)* (gitlab.com/AndrewZaech/azclock) and *Gridgets* (github.com/rebatnaath/gridgets) attach actors to the desktop on GNOME 50, then use the most robust approach. The widgets must:
  - show on every workspace
  - stay below all normal windows
  - never appear as windows (Alt-Tab, overview, dock)
  - not move during workspace-switch animations
- **DING:** keep the widget layer stacked directly above DING's desktop window and below every normal window. Restack whenever the display emits `restacked`. Find out how to identify DING's window from DING's source code. Test with DING on and off.
- **Settings window:** `prefs.js` built with libadwaita. Never import Gtk in shell code, and never import St or Clutter in prefs.
- **Code quality:** follow the gjs.guide review guidelines even though the app ships through GitHub. `enable()` and `disable()` must be clean: destroy every actor, remove every main-loop source and disconnect every signal.

### 4.3 Repo layout
- `daemon/`: the Rust daemon (Cargo)
- `extension/`: the TypeScript extension
- `packaging/`: debian files, systemd unit, D-Bus service file, polkit policy
- `tests/fixtures/`, `docs/`, `scripts/`, `po/`
- A top-level `Makefile` (or `justfile`) with these targets:
  - `build`, `test`, `lint`
  - `install-user` (development install into ~/.local) and `uninstall-user`
  - `deb`
  - `dev-shell` (nested GNOME session)
  - `screenshots`

## 5. Widgets

These rules apply to every widget:
- It has a **compact view**, which is always visible, and an **expanded view**. While locked, a click expands it in place; Esc or a click outside collapses it.
- It has size presets S, M and L, and can be freely resized in edit mode.
- Its own settings choose which fields show, how much time graphs cover (1, 5, 15 or 60 minutes) and the thresholds.
- Live numbers use tabular figures, so digits never jitter.
- Status colors (normal / warning / critical) come from the alert thresholds in §5.7.

### 5.1 CPU
- **Compact view:**
  - total usage, as a ring or bar
  - package temperature
  - average clock speed
  - mini history graph of usage and temperature
- **Expanded view:**
  - usage bar for each thread, clock speed for each core, temperature for each core where available
  - load average (1/5/15 minutes), user/system/iowait split, uptime, process and thread counts
  - governor and energy-performance preference, turbo state
  - active power profile, read over D-Bus from `org.freedesktop.UPower.PowerProfiles`, or `net.hadess.PowerProfiles` if the first is missing
  - a **"Throttling" badge** whenever Intel's `thermal_throttle/*_count` counters go up
  - package power in watts, when available (see "Optional power readings" below)
  - the 5 processes using the most CPU, grouped by app, with app icons (find the app through its cgroup or systemd scope and its .desktop file)
- **Static info:**
  - model and vendor
  - codename, when a small built-in lookup table knows it (leave it out rather than guess)
  - cores and threads, base and max clock speed, L1d/L1i/L2/L3 cache
  - notable instruction sets (AVX2, AVX-512, AES-NI, SHA, VT-x/AMD-V), microcode version
  - PL1/PL2 power limits, when readable
  - a summary of CPU vulnerability mitigations
- **Sources:**
  - `/proc/stat` deltas and `/proc/cpuinfo`
  - `/sys/devices/system/cpu/*/{cpufreq,cache,thermal_throttle}` and `/sys/devices/system/cpu/vulnerabilities`
  - hwmon, chosen **by name** (`coretemp` on Intel; `k10temp` or `zenpower` on AMD). Never choose it by its `hwmonN` index, which changes between boots.
  - `/sys/class/thermal` as a fallback
- **Optional power readings:** on current kernels only root can read RAPL `energy_uj`; this guards against the Platypus side-channel attack. Settings offers an opt-in that explains this trade-off. When I accept, it uses pkexec to:
  - install a udev rule that lets a `deskpulse` group read the counter
  - add me to that group (takes effect after I log out and back in)

  The same settings page can undo all of it.

### 5.2 RAM
- **Compact view:**
  - used / total and percentage
  - a stacked bar of used, cache and free memory
  - swap use
  - mini history graph
- **Expanded view:**
  - available, buffers/cache and shared memory
  - swap, plus zram/zswap if present
  - memory pressure (PSI, `/proc/pressure/memory`)
  - the 5 processes using the most memory, grouped by app (use PSS where it is cheap to read, otherwise RSS)
- **Hardware view:**
  - a drawn **slot map** showing each slot, filled or empty, with its locator (for example ChannelA-DIMM0)
  - for each module: size, type (DDR4/DDR5/LPDDR…), form factor (SODIMM/DIMM/soldered), rated and configured speed in MT/s, manufacturer, part number, rank, voltage
  - installed total vs usable total, and the maximum capacity the board supports
  - channel mode (single/dual), worked out from which channels hold modules, and labeled as worked out
- **Sources:**
  - `/proc/meminfo`
  - SMBIOS data from systemd-udev's `dmi_memory_id` properties (`MEMORY_DEVICE_*` in `udevadm info /sys/devices/virtual/dmi/id`). Normal users can read these. Confirm that on my machine and parse them in the daemon.
  - Fallback, only when those properties are missing: a "Read memory details" button. When the user clicks it, it runs `pkexec dmidecode -t memory` once and caches the result. Never ask for a password unprompted.
- Serial numbers are hidden by default.

### 5.3 GPU
- **More than one GPU:** on hybrid laptops, show the dGPU and the iGPU together (as stacked rows or tabs). The user picks which GPUs each widget shows.
- **NVIDIA (through NVML):**
  - name, driver and CUDA version, VBIOS, PCIe generation and width (current and max)
  - utilization of the GPU, memory, encoder and decoder
  - temperature, with the slowdown and shutdown thresholds
  - VRAM used and total, clock speeds (current and max), P-state, throttle reasons
  - power draw and power limit, and fan speed (laptop GPUs often report these as N/A; handle that cleanly)
  - running processes, with VRAM per process
- **AMD (amdgpu sysfs and hwmon):**
  - `gpu_busy_percent`
  - VRAM used and total
  - edge, junction and memory temperatures
  - power, clock speeds, fan
- **Intel (i915 or xe; detect which driver is in use):**
  - name, and current, min and max frequency
  - busy % worked out from RC6 / idle-residency deltas (i915 `power/rc6_residency_ms`, xe `gtidle/idle_residency_ms`; confirm the paths on the machine)
  - per-process engine use from DRM fdinfo (the way nvtop does it), read only while the expanded view is open
- **The dGPU's power state is a first-class feature:**
  - Read `/sys/bus/pci/devices/<addr>/power/runtime_status` before anything else.
  - While it says `suspended`, show **"Sleeping, power saving"**, and do not touch NVML or nvidia-smi: either would wake the GPU and drain the battery.
  - Show the PRIME mode (from `prime-select query`).
  - Check whether an open NVML handle stops the GPU from suspending. If it does, open NVML only while the GPU is already awake, and release it after each poll.
- **Compact view:** short model name, utilization, temperature, VRAM bar, power-state badge, mini history graph.
- **Expanded view:** everything above, plus processes.

### 5.4 Time & Date
- **Digital clock:**
  - 12 or 24 hours, taken from GNOME's `clock-format` setting by default and overridable
  - seconds can be shown or hidden
  - weekday and date, with an optional ISO week number
- **Analog clock:** a second hand that moves smoothly or ticks.
- **Expanded view:**
  - a month calendar with today highlighted and buttons to move between months
  - world clocks: by default the ones set in GNOME Clocks (`org.gnome.shell.world-clocks`), or a custom list
- The clock runs entirely in the extension. Drive it with `GnomeDesktop.WallClock`, as the shell's own clock does. That handles alignment to the second or minute, timezone changes, daylight saving time and suspend/resume.

### 5.5 Sound visualizer
- **Source (chosen per widget):**
  - the default output, captured from the default sink's monitor. It follows the user when they switch to headphones, Bluetooth or HDMI.
  - a specific output
  - a microphone or other input
- **Design (chosen per widget):** one of the four designs below (Pillars, Silk, Halo, Aurora), each with its variants. See "The four visualizer designs".
- **Options per widget:**
  - design and variant
  - color mode: Accent, Spectrum or Album art
  - sensitivity: automatic, or a manual gain
  - a "Snappy ↔ Smooth" slider that scales every timing below by 0.6× to 1.6×
  - frequency range
  - stereo on or off (used by Silk's Stereo Lens)
  - a 30 or 60 fps cap
- **Audio processing (in the daemon):**
  - PipeWire capture as float32
  - an FFT with a Hann window (for example 2048 samples, overlapping)
  - 64 log-spaced bands from 30 Hz to 16 kHz, a noise gate, and automatic sensitivity, with each band scaled to 0–1
  - the energy in each range: bass 20–150 Hz, low mids 150–600 Hz, high mids 600 Hz–4 kHz, treble 4–16 kHz, plus RMS and peak
  - beat strength (0–1), from spectral-flux onset detection with an adaptive threshold
  - band values sent out quantized. Each widget resamples the 64 bands to the number it needs: average them to get fewer, interpolate to get more.
- **Battery:**
  - Capture only while the chosen sink is actually playing (watch the PipeWire node state), and disconnect after about 2 seconds of silence.
  - Our own capture must never keep the sink or the audio hardware awake.
  - The extension animates from the stage frame clock and interpolates between frames.
  - It stops drawing when audio is idle, when the screen is locked, and when a maximized or fullscreen window fully covers the widget.
- **Microphone indicator:** check whether monitoring the output turns on GNOME's microphone privacy indicator. It must not; only real microphone capture should. Document what you find and how you solved it.
- **Now playing** (on by default, can be switched off):
  - MPRIS title, artist, album and progress
  - album art from file:// and https:// URLs, cached; fetching remote art can be switched off
  - play/pause, next and previous buttons
  - follows the most recently active player, and handles several players and browser tabs

#### The four visualizer designs

My design canvas "Sound visualizers" shows each design animated, in both themes and in light and dark mode. I will share screenshots or an export of it with you. Match its look and motion; the numbers below are the spec.

**Rules for all four designs**
- All smoothing is exponential and independent of frame rate: it is based on the time since the last frame.
- **Color modes:**
  - **Accent** (default): GNOME's accent color, drifting ±13° in hue from bass to treble, with lighter tips.
  - **Spectrum:** warm for bass, cool for treble (hue from about 12° up to 217°).
  - **Album art:** 2–3 colors taken from the current cover (median cut), cross-fading over 600 ms when the track changes. Falls back to Accent when there is no cover.
  - In light mode, all three modes use deeper shades so the shapes keep their contrast on light cards.
- **Themes:** Frosted Glass draws a soft glow under bright shapes; in Cairo, draw a wider, low-opacity copy of the shape underneath instead of blurring every frame. Native GNOME draws the same shapes crisp, without glow.
- **No flashing:** a beat accent changes brightness by at most 15 %, and never more than 3 times per second.
- **Idle:** after about 2 s of silence, or when playback pauses, ease into the design's idle pose over about 600 ms, then stop redrawing. Respond instantly when sound comes back.
- **Animations off:** when GNOME's animations are turned off, cap at 30 fps and drop rotation and drift. Levels still respond.
- **Sizes:** S, M, L and Wide. The number of bars, points and spokes follows the widget's width, as given below.

**1. Pillars (punchy and classic)**
- **Bars:** capsule-shaped (fully rounded), bass on the left and treble on the right.
  - Number of bars: the width divided by 13 px, kept between 10 and 48.
  - The gap between bars is 55 % of a bar's width.
- **Height:** follows level^0.85. Bars rise in 25 ms and settle in 160 ms. The shortest a bar gets is as tall as it is wide, so it shows as a dot.
- **Peak caps:** a small capsule, about 36 % of the bar width tall, 3 px above the bar. It holds for 350 ms, then falls with gravity (about 2.4 levels/s²).
- **Color:** each bar has a vertical gradient from the base color to a lighter tip. Kick drums brighten the tips by up to 15 %.
- **Variants:**
  - **Rise:** grows from the bottom. Frosted Glass adds a faint reflection under the baseline, 15 % of the widget's height.
  - **Mirror:** grows outward from the center line in both directions, with caps at both ends.
  - **LED:** stacked rounded segments. Unlit segments show at 7–8 % opacity, the peak is a single lit segment, and there is no glow.
- **Idle pose:** a row of dots.

**2. Silk (smooth and elegant)**
- **Curve:** a smooth Catmull-Rom curve through about one point per 9 px of width (16–56 points), filled down to the baseline.
- **Three layers:** front, middle and back settle in 0.16 s, 0.45 s and 1.0 s. The slower layers hang above the front one, like fabric settling.
  - Their fills are at 40 %, 24 % and 16 % opacity, and fade out toward the baseline.
  - The front line is 2 px with glow; the middle line is 1.25 px at 45 % opacity.
- **Color and edges:** a horizontal color gradient runs from bass to treble. Both ends taper smoothly to the baseline over the first and last 10 % of the width.
- **Variants:**
  - **Single:** grows from the bottom.
  - **Stereo Lens:** the left channel sits above a thin center line, and the right channel is mirrored below it.
- **Idle pose:** one flat, soft line.

**3. Halo (the centerpiece, built around Now Playing)**
- **Cover:** the album cover sits in a circle whose radius is 42 % of the widget's radius. With no cover, an accent-colored disc with a note icon takes its place.
- **Spokes** surround the cover, mirrored left and right: bass at the top, treble at the bottom.
  - Number of spokes: the circumference divided by 8 px, kept between 48 and 120.
  - Spoke length follows level^0.85. Spokes rise in 30 ms and settle in 200 ms.
- **Bass:** the cover "breathes", growing up to 7 % larger with the bass (rises in 30 ms, settles in 250 ms).
- **Kicks:** each kick drum sends a thin ripple ring outward over 750 ms, with at most 3 ripples at once.
- **Rotation:** the spokes turn once a minute. The cover never spins.
- **Variants:**
  - **Spokes.**
  - **Ring:** a smooth closed curve filled at about 25 %, with a second, slower outline at 40 % opacity.
- **Layouts:**
  - square (size L): the halo above the title, artist and controls
  - horizontal (size M): the halo on the left, text and controls on the right
- **Controls:** previous, play/pause (an accent-colored button) and next, each at least 44 px.
- **Paused:** the spokes shrink to a ring of dots, the cover dims to about 72 %, and the rotation stops. With no player at all, the widget shows "Nothing playing".
- Halo's default color mode is Album art.

**4. Aurora (ambient, almost part of the wallpaper)**
- **Ribbons:** four soft ribbons of light, from bottom to top: bass, low mids, high mids, treble. Each one is the sum of two slow sine waves drifting at different speeds, with periods of about 20, 13, 10 and 6 s.
- **Reacting to sound:**
  - The energy in each range raises the height and thickness of its ribbon (rises in 80 ms, settles in 500 ms).
  - The treble ribbon gets a fine shimmer.
  - Kick drums add a brightness swell of at most 12 %.
- **Soft edges:** each ribbon is drawn as 4 stacked strokes that get narrower and more opaque toward the middle. Use additive blending on dark Frosted Glass and normal blending everywhere else. The left and right edges fade out.
- **Variants:**
  - **Card.**
  - **Edge strip:** no frame. It spans the full width of a monitor along the bottom or top edge and fades into the wallpaper, staying clear of the dock and top bar.
- **Idle pose:** dims to about 45 % and drifts to a stop.

### 5.6 Network
- **Compact view:**
  - connection icon and name (the SSID, or "Ethernet")
  - live download and upload speed, with a two-line history graph
  - Wi-Fi signal bars
- **Expanded view:**
  - connection type, SSID, band (2.4/5/6 GHz), channel and frequency, link rate, security (WPA2/WPA3), signal %
  - IPv4 and IPv6 addresses, gateway, DNS servers, MAC address (hidden by default)
  - VPN status and the metered-connection flag
  - latency to the gateway and to a configurable host. Use an unprivileged ICMP socket (check `net.ipv4.ping_group_range`), and fall back to timing a TCP connect.
  - public IP: off by default, with a configurable lookup service, refreshed only when the connection changes or on request
- **Data usage** (on by default, can be switched off):
  - daily and monthly totals for each interface, stored in `~/.local/state/deskpulse/`
  - totals stay correct across reboots and counter resets
  - configurable start day for the monthly cycle
  - a chart for today, this month and the last 30 days, plus a reset button
- **Sources:** `/sys/class/net/*/statistics`, and NetworkManager over D-Bus (no root needed).
- **Units:** bits or bytes per second, scaled automatically.

### 5.7 Alerts
- **Rules:** CPU temperature, GPU temperature, RAM %, swap %, CPU staying high, network lost.
- Each rule has a threshold, a duration, hysteresis and a cooldown, so it never spams. Alerts arrive as GNOME notifications.
- **Default temperature limits:** the sensor's own `max`/`crit` value minus a margin, when the sensor reports one; otherwise 90 °C.
- The same thresholds drive the widgets' warning and critical colors.
- Everything is editable, and each rule can be switched off.

## 6. Desktop behavior and editing
- There are two modes, **Locked** (the normal state) and **Edit**. Switch with a configurable shortcut (default Super+Alt+W) or from Settings.
- **Edit mode:**
  - every widget shows an outline and handles, and can be dragged from anywhere on it
  - widgets snap to an 8 px grid, with alignment guides to screen edges and other widgets
  - each widget has a resize handle, a gear button that opens its settings page, and a remove button
  - an "Add widget" palette, undo, and "Reset layout"
- **Locked mode:** no dragging. A click expands the details, or widgets ignore clicks entirely (a setting).
- **Layout:**
  - saved separately for each monitor setup
  - when a monitor is unplugged, its widgets move to the primary monitor for the time being, and their saved positions are kept
- **First run:** a tidy default layout on the right side of the primary monitor, and a one-time notification pointing to Settings.
- No glitches in the overview, during workspace switches, with fullscreen apps, or with "show desktop".

## 7. Visual design
There are two built-in themes, picked in Settings and equally polished. The default is **Frosted Glass**.

**Shared design rules** (all values in one tokens file):
- an 8 px spacing grid
- corner radius 20 px for cards and 10 px for chips inside them
- the system UI font
- one large main value per widget, a small uppercase label, and dimmer secondary values
- the accent color from GNOME's `accent-color` setting, updated live
- the same status colors everywhere, tuned to read well in both light and dark mode
- graphs drawn with 1.5 px lines and a soft gradient fill, with no grid lines
- transitions of 150–250 ms with ease-out, turned off when GNOME's animations are off (`enable-animations`)
- global scale 75–200 %, opacity per widget, and respect for GNOME's text scaling and HiDPI

**Frosted Glass:**
- See-through cards over a blurred view of the wallpaper, with a faint 1 px inner highlight and a soft shadow. Opacity and blur strength are adjustable.
- Light and dark variants follow GNOME's color scheme and the matching wallpaper (`picture-uri` / `picture-uri-dark`).
- Because the widgets sit directly on the wallpaper, blur GNOME's own rendered background **once** instead of blurring every frame (study how *Blur my Shell* does static blur on GNOME 50). Redo the blur only when the wallpaper, color scheme, monitor layout or a widget's size or position changes.
- **Readable text on any wallpaper:** measure how bright the wallpaper is under each widget (a rough value is fine) and choose light or dark text to match.

**Native GNOME:**
- Solid cards in the libadwaita style (Adwaita card colors, borders and shadows).
- Follows light/dark mode and the accent color; no blur.
- Quiet and crisp, so it looks like part of GNOME.

## 8. Settings window (libadwaita)
- **General:**
  - theme, accent override, scale, opacity, blur strength
  - °C or °F, bits or bytes
  - polling: Normal (1 s), automatic battery saver, or custom
  - pause while locked
- **Layout:** edit-mode shortcut, grid size, what a click does in locked mode, reset.
- **One page per widget type.**
- **Audio:** sources, default style, sensitivity, fps cap, album-art fetching.
- **Network:** interface (automatic or chosen), ping host, public-IP opt-in, start day of the usage cycle, reset.
- **Alerts.**
- **Privacy:** a privacy mode that hides serial numbers, MAC addresses and IP addresses (handy for screenshots).
- **Diagnostics:**
  - daemon status and a restart button
  - the capability report and "copy debug info"
  - turning on optional power readings and reading memory details
- **About.**

All settings can be exported to JSON and imported back. Settings live in GSettings (the schema is shipped and compiled). The layout lives in GSettings or in `~/.config/deskpulse/`.

## 9. Performance and power budgets
Measure all of these and report the numbers in `docs/PERFORMANCE.md`:
- **No audio:** with all six widgets running and 1 s polling, the daemon averages at most 0.5 % of one core and uses at most 25 MB RSS.
- **Visualizer at 60 fps:** measure each of the four designs at size L, and Aurora's edge strip across a full monitor. In every case the daemon uses at most 3 % of one core, gnome-shell gains at most 3 % CPU, and there are no visible dropped frames.
- **On battery:** polling slows down and the visualizer is capped at 30 fps.
- **Screen locked or blanked:** the extension causes no wakeups and the daemon is idle.
- **dGPU:** stays `suspended` for 10 minutes while all widgets run and nothing else uses it.

Measure with `pidstat` over 60-second windows and count wakeups with `powertop`.

## 10. Testing and verification
- **Rust unit tests** for every parser, run against fixtures:
  - the ones captured from my laptop
  - synthetic trees for an AMD CPU (`k10temp`), an AMD GPU (`amdgpu`), Intel Xe, a desktop without a battery, a machine without the NVIDIA driver, soldered or single-slot RAM, and an Ethernet-only machine
- **Audio-processing tests:** sine sweeps land in the right bands; silence gives zeros; clipping is handled.
- **Daemon integration tests** on a private bus (`dbus-run-session`), using `--sysroot` fixtures.
- **Extension tests:**
  - `tsc` and ESLint pass with no errors
  - it runs in a nested shell started with `dbus-run-session gnome-shell --devkit --wayland` (GNOME 49 and later). This needs the `/usr/libexec/mutter-devkit` binary; find which Ubuntu package ships it.
  - enabling and disabling it 20 times leaves no errors or leaks in the journal
- **Acceptance test in my real session.** On Wayland the shell can't be reloaded, so tell me when to log out and back in. Write the checklist to `docs/ACCEPTANCE.md` and walk me through it:
  1. **CPU:** shows the i5-10300H with 4 cores / 8 threads. Temperatures and clock speeds rise under `stress-ng --cpu 8 --timeout 60s`, and the throttle badge appears if it throttles.
  2. **RAM:** the slot map matches `sudo dmidecode -t memory` (size, type, form factor, speed, part number).
  3. **NVIDIA GPU:**
     - At idle in on-demand mode, the GTX 1660 Ti shows "Sleeping" and stays `suspended`.
     - Under an app using PRIME offload (`__NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia glxgears`, or `vkcube`), it wakes and shows load, temperature and the process.
     - Afterwards it goes back to "Sleeping".
  4. **Intel GPU:** the UHD 630 shows its frequency and busy %.
  5. **Sound:**
     - Every design and variant (Pillars, Silk, Halo, Aurora) reacts to music in a browser and in Spotify, and matches the design canvas.
     - Each one follows a switch to headphones, and on pause settles into its idle pose and stops drawing.
     - Output monitoring does not turn on the microphone indicator.
     - Now-playing info and controls work.
  6. **Network:**
     - Speeds match a real download.
     - SSID, band and signal are correct, and switching networks updates them.
     - Usage totals survive a reboot.
  7. **Clock:** follows the locale and the 12/24-hour setting. A timezone change applies at once, and the time is right after suspend/resume.
  8. **Editing:** drag, resize and snap work with DING on and off, and the layout survives logging out and in and plugging or unplugging a monitor.
  9. **Themes:** both themes are readable in light and dark mode, on bright and dark wallpapers.
  10. **Budgets:** every budget in §9 is met.

## 11. Build order (the complete product, not an MVP)
Each milestone ends with its tests passing and a commit. Nothing is left stubbed "for later".
1. **Scaffold:** repo, Makefile, CI, AGENTS.md, fixtures from the probe.
2. **Daemon core:**
   - D-Bus service and activation
   - subscriptions and history
   - awareness of battery and screen lock
   - capability report and developer flags
3. **Data collection:**
   - CPU and RAM (including the hardware details)
   - GPU: NVIDIA, AMD and Intel, with the power-state check
   - network, including the usage store and latency
   - audio capture and processing, MPRIS, alerts
4. **Extension core:**
   - D-Bus client
   - desktop layer and DING stacking
   - layout engine (multiple monitors, saving), edit mode
   - theme system, including the one-time blur
   - widget base: compact and expanded views, sizes S/M/L
5. **All six widgets**, complete.
6. **Settings window, notifications, translation support.**
7. **Packaging:**
   - a `.deb` that installs:
     - the daemon in `/usr/bin`
     - the systemd user unit and the D-Bus service file
     - the extension in `/usr/share/gnome-shell/extensions/`
     - the compiled schemas, the polkit policy, and the root-owned helper for the optional features
   - the privileged helper must not be writable by users, so those optional features exist only in the .deb install
   - a note after install to log out and back in
   - a clean uninstall
   - `make install-user` for development
8. **GitHub polish:**
   - README with features, screenshots and a GIF recorded in the nested shell with `--mock`, install, uninstall, troubleshooting, and an FAQ ("Why an extension?", "Will it wake my NVIDIA GPU?")
   - LICENSE, CONTRIBUTING, CHANGELOG
   - an issue template that asks for the `deskpulsed --probe` output
   - GitHub Actions in an `ubuntu:26.04` container: build, test and lint on every push; build the `.deb` and attach it to the release on each tag
9. **Performance pass** and the acceptance test with me.

## 12. Out of scope
- other widget types (disk, battery, weather…)
- per-app network bandwidth (needs root or eBPF)
- controlling hardware (fan curves, overclocking)
- X11 sessions
- other desktop environments

## 13. Definition of done
- Every feature in this document works on my laptop.
- All tests pass and lint is clean.
- The `.deb` installs and uninstalls cleanly for a fresh user.
- Every budget in §9 is met.
- The README is complete, with real screenshots.
- We have gone through the acceptance checklist together and it passes.
