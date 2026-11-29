# Changelog

All notable changes to Deskpulse. The format follows [Keep a Changelog](https://keepachangelog.com/), versions follow
[Semantic Versioning](https://semver.org/).

## [0.1.0] - unreleased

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
