# Changelog

All notable changes to Deskpulse. The format follows [Keep a Changelog](https://keepachangelog.com/), versions follow
[Semantic Versioning](https://semver.org/).

## [0.3.0] - 2026-12-03

### Changed
- **Time & Date widget redesigned.** On wide cards the clock sits on the left and a full-height month calendar on
  the right; narrow, tall cards put the calendar under the clock. The calendar has straight columns, a round
  marker for today, the month and year above it, dimmed weekends and faint days of the neighbouring months, and
  always six rows so the card keeps its shape. Seconds and AM/PM are drawn smaller on the same baseline, the time
  is sized to fit the card, the analog face is larger with minute ticks, and world clocks mark a different day
  with +1/−1. The expanded view shows only the clock on top of its bigger calendar (which gained a Today button)
  and lists each world clock's offset. The week number is translated (German: "KW 49").

### Fixed
- **Empty rows in the settings window**: every title with an `&` was blank, among them the Time & Date page and
  widget, "Look & Transparency", the CPU "load, uptime, governor & process counts" row, two RAM rows, a GPU row,
  all three network rows and two visualizer subtitles. Adwaita read them as markup; markup is now off for every
  row. `make test` opens the real settings window in English and German and fails on any empty label.
- **Settings window half in English on a German system**: the widget options, choice lists, presets, alert rules
  and most row titles were never extracted for translation, so "CPU-Modell anzeigen" sat next to "Show
  temperature". Every text in the settings window is now translatable, and the German translation is complete,
  including the labels on the desktop cards that were still English ("Usr", "Mem", "TOP APPS" and others).

## [0.2.1] - 2026-12-02

### Fixed
- **Widgets went blank after a few hours, only the clock kept working.** The daemon leaked one file descriptor
  every ~8 s while the NVIDIA GPU was awake: libnvidia-ml opens an eventfd each time it is loaded and never closes
  it, and the NVML handle was loaded and unloaded around every idle GPU poll (the capability check did the same).
  After about two hours the daemon hit the limit of 1024 open files and every reading failed. The library is now
  loaded once and kept; the descriptor count stays flat.
- **The daemon could freeze for good**: dropping the audio capture waited for the PipeWire thread on the engine loop,
  so a capture thread that could no longer be woken stopped all readings, made every Subscribe time out and made
  the daemon ignore SIGTERM. The capture thread is now told to stop without waiting for it there, and a capture
  thread that cannot be started is retried later instead of taking the daemon down.
- A capture stream that failed to start was retried four times a second and logged each time (thousands of
  "could not start capture" lines); it now backs off from 2 s to 30 s.
- A failed NVML start (for example right after a resume) switched GPU readings off until the daemon restarted;
  it is now tried again every minute and the capability report follows.

## [0.2.0] - 2026-11-30

### Added
- **CPU widget**: new `Show CPU model` setting displaying a condensed processor name on the desktop card (full model remains in the expanded view).
- **Sound visualizer**: Oscilloscope (real-time zero-crossing-stabilized PCM waveform: Line, Stereo Dual, Liquid Fill) and Soundwave (scrolling Mirror Tape and Smooth Horizon) designs, universal rotation (0°/90°/180°/270° and custom angle with aspect-ratio swap and edit-mode quick-rotate button), and a compact non-clickable now-playing footer bar.
- **Transparency & glass presets**: one-click surface presets (*Airy Glass*, *Clear / Floating*, *Frosted Glass*, *Native GNOME*) plus global and per-widget background opacity and border/shadow controls.
- **Always-visible compact sections**: load split, per-thread activity strip, metadata grid, memory breakdown/PSI, stacked multi-GPU view, mini month calendar, and live network link/IP/latency/usage tiles right on desktop cards.
- **Tests & CI**: Node unit test suite (`extension/tests/unit.mjs`) covering surface math, blur math, time-series warm-up, rotation geometry, beat limiting, color extraction, thresholds, and CPU model formatting; shellcheck and version alignment checks in `make lint`.

### Fixed
- **Daemon alerts**: out-of-phase topic ticks no longer reset pending sustained-duration alert timers.
- **PipeWire & DSP**: guarded against zero/low sample rates (e.g. 8/16 kHz Bluetooth HFP streams), zeroed bands above Nyquist, and respected PipeWire buffer chunk offsets.
- **Multi-GPU & idle power**: isolated per-GPU DRM `fdinfo` history across multiple GPUs, and released the NVML handle when the daemon goes idle.
- **History, usage, latency & safety**: fixed history ring shrinking on sub-second overwrites at capacity; added `"available": true` to real `GetUsage` reports and preserved pending rows on failed SQLite commits; bounded latency probes with a concurrency guard and skipped `0.0.0.0` VPN gateways; hardened `/proc/<pid>/stat` parsing and `.desktop` lookup; unified RAPL path lookup and processor counting; improved `file://localhost/` art URLs and media transport state updates.
- **Extension & preferences**: fixed the media "Next" button reactivity bug; stopped Audio preferences from resetting the saved `audio-source` on open; wired global audio defaults (`audio-fps`, `audio-sensitivity`, `audio-source`) and 15↔30 fps switching to live visualizers; raised `RunPrivilegedSetup` D-Bus timeout to 2 minutes for `pkexec` password entry; eliminated blur cache startup deletion race and redundant double blur renders; guarded async widget/prefs callbacks against use-after-destroy and timer/pointer-grab leaks; separated lock-screen and overview visibility states; updated units and privacy mode immediately on widgets.
- **Packaging & scripts**: hardened `deskpulse-helper` udev rule and `dmidecode` lookup; sanitized Snap-injected environment overrides in `scripts/dev-shell.sh`; fixed syntax and temp-file cleanup in helper scripts.

## [0.1.0] - 2026-11-28

First complete version.

### Fixed
- **Edit mode:** the gear and remove buttons on a widget did nothing. The press was taken by the widget's own
  drag handler, which grabbed the pointer and cancelled the button's click. A widget just added from the palette
  can be removed again.
- **Visualizer froze for good** until the widgets were restarted. The daemon waited for other services inside the
  loop that also sends the audio frames, so one frozen media player stopped everything. Media players, UPower and
  NetworkManager are now asked beside the loop, with time limits. The capture also restarts a stream that stops
  delivering, reconnects when PipeWire restarts, and the extension restarts a frame loop that died, survives a
  frame that throws, re-checks its "covered by a window" verdict and retries a failed subscription.
- The privileged buttons in Settings → Diagnostics (CPU power readings, read memory details) crashed the request
  ("no reactor running"): `pkexec` is now started on the tokio runtime.
- Alert notifications stayed off after switching them off and on again.
- Two players playing at once made the Sound widget switch between them every second.
- The public IP was never looked up again after switching the option off and on, after a failed lookup or after
  changing the lookup service.
- Dragging a widget to another monitor stops it following the pointer.
- RAM widget showed "0.0 GiB" usable memory after a rebuild; memory voltage no longer shows "1 V" for 1.2 V modules.
- CPU temperature kept its critical colour when cooling down to the warning level.
- Network widget: unattached chart canvases piled up, and the MAC row swallowed clicks while it was rebuilt every
  second. Expanding a widget no longer adds a handler each time. The "Show now playing" switch takes effect without
  a restart. A subscription changed while its first request was in flight now reaches the daemon.
- `%` or `\x` followed by non-ASCII text could panic the URL and cgroup-name decoders.
- The `.deb` systemd unit no longer sets `ProtectHome=read-only` without write access to the state and cache folders.
- Settings: the variant row showed the wrong default, "Reset data usage" asks for a second click, `#rgb` accent colours work.

### Added
- **Daemon `deskpulsed`** (Rust): CPU, RAM (including SMBIOS module details), GPU (NVIDIA through NVML, AMD through
  amdgpu sysfs, Intel i915/xe), network (throughput, NetworkManager details, latency, public IP opt-in, data usage
  store), PipeWire audio analysis, MPRIS, alerts, history ring buffers, D-Bus API version 1.
- The dGPU power state is checked first; a sleeping GPU is never touched.
- **GNOME Shell extension** (TypeScript, GNOME 50): desktop layer above DING and below all windows, six widget types
  (CPU, RAM, GPU, Time & Date, Sound visualizer, Network), compact and expanded views, edit mode with snapping and
  guides, per-monitor-setup layouts, Frosted Glass (static blur) and Native GNOME themes.
- Four visualizer designs (Pillars, Silk, Halo, Aurora) with variants, three colour modes, now-playing panel.
- libadwaita settings window, alerts as notifications, privacy mode, settings export and import.
- `.deb` package with a root-owned helper for the optional CPU power readings.
- Developer tools: `--probe`, `--dump`, `--sysroot`, `--mock`, nested-shell test runner.
