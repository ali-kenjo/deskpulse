# Deskpulse

Desktop widgets for **GNOME on Wayland** (Ubuntu 26.04 LTS, GNOME 50). CPU, RAM, GPU, time and date, a sound visualizer and
network, sitting on the wallpaper, behind all windows, on every workspace, the way Rainmeter does on Windows, but native.

![The desktop with all six widgets](docs/screenshots/desktop.png)

*Screenshots are recorded with the daemon's synthetic `--mock` data on one of Ubuntu 26.04's default wallpapers ("Big Dipper" by mizuno-as).*

## Features

* **CPU**: usage ring, package temperature, clock, history graph; expanded: every thread with clock and temperature, load,
  governor, turbo, power profile, throttling badge, top processes grouped by app, model, caches, instruction sets, mitigations.
* **RAM**: used / cache / free, swap, pressure; expanded: top processes, and a drawn **slot map** of the memory modules
  (size, type, speed, maker, part number, channel mode).
* **GPU**: every GPU of a hybrid laptop (NVIDIA through NVML, AMD, Intel i915/xe). A sleeping NVIDIA GPU shows
  **"Sleeping, power saving"** and is never woken up by Deskpulse.
* **Time & Date**: digital or analog, month calendar, world clocks (from GNOME Clocks or your own list).
* **Sound visualizer**: four designs (**Pillars**, **Silk**, **Halo**, **Aurora**) with variants, Accent / Spectrum / Album-art
  colours, now-playing panel with controls. Captures the output you listen to (or a microphone), only while it plays.
* **Network**: live speeds, Wi-Fi details, latency, optional public IP, and daily/monthly **data usage**.
* **Alerts** as GNOME notifications, with duration, hysteresis and cooldown so they never spam.
* **Two themes**: Frosted Glass (a wallpaper blur computed once, not every frame) and Native GNOME.
* **Edit mode** (Super+Alt+W): drag, resize, snap to an 8 px grid with alignment guides, add and remove widgets, undo.
  Works with **Desktop Icons NG** switched on or off. Layouts are remembered per monitor setup.

| Sound visualizer designs | Edit mode |
|---|---|
| ![Designs](docs/screenshots/designs.gif) | ![Edit mode](docs/screenshots/edit-mode.png) |

## How it works, and why an extension

On Wayland an ordinary window cannot pin itself to the desktop or choose its position, so the widgets are drawn by a
**GNOME Shell extension**. To keep the shell fast, the extension only draws; a small Rust daemon, **`deskpulsed`**, reads
`/proc`, `/sys`, NVML and PipeWire and talks to it over D-Bus ([API](docs/DBUS_API.md)). The daemon is idle whenever no
widget is listening (for example on the lock screen).

## Install

Needs Ubuntu 26.04 (GNOME Shell 50) on x86_64.

```bash
sudo apt install ./deskpulse_0.3.0_amd64.deb        # from the Releases page
```

Log out and back in (GNOME only finds new extensions at login), then enable it in the **Extensions** app or with

```bash
gnome-extensions enable deskpulse@ali-kenjo.github.io
```

Your widgets appear on the right side of the primary monitor. Press **Super+Alt+W** to arrange them.

**From source**: `make install-user` (needs the packages from [CONTRIBUTING](CONTRIBUTING.md)), log out and in.

## Uninstall

```bash
sudo apt remove deskpulse          # removes the extension, daemon, helper and the optional udev rule
# development install:
make uninstall-user
```

Your settings stay in dconf (`dconf reset -f /org/gnome/shell/extensions/deskpulse/`) and the data-usage database in
`~/.local/state/deskpulse/`.

## Privacy and power

* No telemetry. The only network requests are the **public-IP lookup** (off by default) and **album-art addresses** supplied
  by your media player (can be switched off).
* Everything is optional: a missing sensor shows "Not available" with the reason and a hint, never an error.
* Polling slows down on battery; the visualizer is capped at 30 fps; nothing runs while the screen is locked.
* **Optional, needs your password, reversible**: CPU power readings (the energy counter is root-only because of the Platypus
  side-channel attack) and reading memory module details with `dmidecode` when the machine does not publish them.

## Troubleshooting

| Problem | What to do |
|---|---|
| No widgets after installing | Log out and in, then enable the extension. `gnome-extensions info deskpulse@ali-kenjo.github.io` shows errors. |
| Widgets say "Waiting for the Deskpulse daemon" | `systemctl --user status deskpulsed`; `deskpulsed --probe` shows what is detected. |
| A value shows "Not available" | Settings → Diagnostics lists every feature with the reason and the fix. |
| GPU shows "Sleeping" and I want numbers | That is the point: wake it with an app (`__NV_PRIME_RENDER_OFFLOAD=1 glxgears`). A monitor on the dGPU's HDMI port keeps it awake. |
| Visualizer is flat | Check the audio source in the widget's settings; output is monitored only while something plays. |
| Widgets hidden behind desktop icons | Update the extension; it stacks itself above DING's window. |

## FAQ

**Why an extension?** Because on Wayland only the compositor can put things on the desktop layer. No X11 tricks are used.

**Will it wake my NVIDIA GPU?** No. It reads `power/runtime_status` first and does not call NVML or `nvidia-smi` while the card
is suspended. While it is awake and idle, it polls rarely so its own queries cannot keep it from suspending again.

**Does the visualizer light the microphone indicator?** Monitoring the output uses a passive stream on the sink's monitor,
not a microphone capture; see `docs/DECISIONS.md` for how this was checked.

**Can I use it on AMD or Intel only?** Yes. Every sensor is optional; Deskpulse was written to degrade gracefully.

## Development

`AGENTS.md` is the entry point (architecture, commands, gotchas); `docs/SPEC.md` is the product spec; `make test` and
`make lint` must pass. Licensed under **GPL-3.0-or-later**. Copyright © Ali Kenjo.
