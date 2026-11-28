# Acceptance checklist (real session)

Wayland cannot reload GNOME Shell, so these steps need a real login. Tick them off together with the author.

**Install**

```bash
make deb && sudo apt install ./dist/deskpulse_*_amd64.deb     # or: make install-user
```

Log out and back in, then `gnome-extensions enable deskpulse@ali-kenjo.github.io`. The old, disabled Opaline extension
(`opaline-desktop@ali-kenjo.github.io`) can be removed first.

| # | Check | How | Pass |
|---|---|---|---|
| 1 | **CPU** shows the i5-10300H, 4 cores / 8 threads | Expand the CPU widget | ☐ |
| 1b | Temperature and clocks rise under load; the throttling badge appears if the CPU throttles | `stress-ng --cpu 8 --timeout 60s` | ☐ |
| 2 | **RAM** slot map matches the real modules (size, type, form factor, speed, part number) | Expand RAM; compare with `sudo dmidecode -t memory` | ☐ |
| 3a | **NVIDIA** idle in on-demand mode (not possible on the author's HP laptop: the driver says `Runtime D3 status: Not supported`, so the GPU never suspends; test on other hardware): "Sleeping, power saving", `runtime_status` stays `suspended` | **Unplug the HDMI monitor first** (a display on the dGPU keeps it awake). `watch -n1 cat /sys/bus/pci/devices/0000:01:00.0/power/runtime_status` | ☐ |
| 3b | It wakes under PRIME offload and shows load, temperature and the process | `__NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia glxgears` (or `vkcube`) | ☐ |
| 3c | Afterwards it returns to "Sleeping" | stop the app, wait ~10 s | ☐ |
| 4 | **Intel UHD 630** shows frequency and busy % | GPU widget, Intel tab | ☐ |
| 5a | Every design and variant reacts to music in a browser and in Spotify | Settings → Sound, change design/variant | ☐ |
| 5b | Each follows a switch to headphones; on pause it settles into its idle pose and stops drawing | switch the output; pause | ☐ |
| 5c | Output monitoring does **not** light the microphone indicator | play music, watch the top bar | ☐ |
| 5d | Now-playing info and controls work | expand the Sound widget | ☐ |
| 6a | **Network** speeds match a real download | `curl -o /dev/null <big file>` | ☐ |
| 6b | SSID, band, signal are right and update when switching networks | expand Network | ☐ |
| 6c | Usage totals survive a reboot | note totals, reboot, compare | ☐ |
| 7 | **Clock** follows the locale and the 12/24 h setting; a timezone change applies at once; time is right after suspend/resume | change `clock-format`, timezone, suspend | ☐ |
| 8a | Drag, resize and snap work with DING **on** and **off** | Super+Alt+W | ☐ |
| 8b | The layout survives log out/in and plugging or unplugging a monitor | | ☐ |
| 9 | Both themes are readable in light and dark mode on bright and dark wallpapers | Settings → General | ☐ |
| 10 | Every budget in `PERFORMANCE.md` is met on the real hardware | `scripts/measure-daemon.sh`, `pidstat`, `powertop` | ☐ |
| 11 | `sudo apt remove deskpulse` leaves nothing behind (udev rule, group, extension) | | ☐ |

## Result of the run on the author's laptop (2026-11-28)

| Item | Outcome |
|---|---|
| Install, enable, widgets, German UI, both themes, light/dark | passed |
| Edit mode: drag, resize, snap, add, remove, palette; layout kept per monitor setup | passed |
| 3a / 3c dGPU "Sleeping" | **not testable**: this laptop's driver reports `Runtime D3 status: Not supported`, the GPU never suspends |
| 3b PRIME offload: load, temperature and `glxgears` shown | passed (daemon readings checked: 11 %, 46 °C, P8, 5.9 W, process listed) |
| 5c microphone indicator while music plays | no problem reported (fix: `Stream/Input/Audio/Internal`) |
| 7 clock 12/24 h and timezone | no problem reported |
| CPU power readings opt-in (pkexec + udev rule) | **skipped, untested** |
| 10 budgets | daemon budgets met; visualizer misses 3 % (≈ +13 % at 30 fps, ≈ +23 % at 60 fps); see PERFORMANCE.md |
| 11 `apt remove` leaves nothing behind | passed: binary, helper, policy, D-Bus and systemd files, extension, schema, man page gone; no `deskpulse` group, daemon stopped. Settings (dconf), usage database and cache remain on purpose |
