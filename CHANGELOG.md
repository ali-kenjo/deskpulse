# Changelog

All notable changes to Deskpulse. The format follows [Keep a Changelog](https://keepachangelog.com/), versions follow
[Semantic Versioning](https://semver.org/).

## [0.1.0] - unreleased

First complete version.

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
