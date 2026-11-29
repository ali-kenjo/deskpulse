# D-Bus API (version 1)

The daemon `deskpulsed` owns `io.github.ali_kenjo.Deskpulse1` on the **session bus**, object path
`/io/github/ali_kenjo/Deskpulse1`, interface `io.github.ali_kenjo.Deskpulse1`.
The machine-readable description is [`docs/dbus/io.github.ali_kenjo.Deskpulse1.xml`](dbus/io.github.ali_kenjo.Deskpulse1.xml)
(installed to `/usr/share/dbus-1/interfaces/`). The property `ApiVersion` (`u`) is `1`.
Breaking changes bump the number in the bus name (`Deskpulse2`), so old clients keep working.

**Convention.** Structured data travels as **JSON text inside `a{sv}` string variants**. The API stays
small and a client only needs `JSON.parse`. Numbers that are hot (spectrum frames) use native types.

The daemon is started by D-Bus activation (`deskpulsed.service`, a systemd *user* unit) and restarts on
failure. It is **idle** (no timers, no wakeups, NVML closed, PipeWire disconnected) whenever nobody is
subscribed. Subscriptions are bound to the caller's unique name: when a client leaves the bus, its
subscriptions are dropped.

## Methods

| Method | Signature | Description |
|---|---|---|
| `GetStaticInfo` | `() → a{sv}` | Hardware facts. Keys `cpu`, `gpu`, `ram_hardware`, `system`; each value is JSON. |
| `GetCapabilities` | `() → a{sv}` | One key per feature (`cpu.temperature`, `gpu.nvidia`, …). Value is JSON `{id, label, available, reason, hint, detail}`. `reason` and `hint` are `null` when available. |
| `Subscribe` | `(a{sv}) → s` | Start receiving data; returns a subscription id (`s1`, …). Options below. |
| `UpdateSubscription` | `(s id, a{sv})` | Replace a subscription's options (for example when a card expands). |
| `Unsubscribe` | `(s id)` | Stop. |
| `GetHistory` | `(s metric, u seconds) → a(xd)` | `(unix ms, value)` pairs. Up to 3600 s come from the 1 s ring buffer, longer windows (up to 86 400 s) from the 1-minute averages. |
| `ListAudioDevices` | `() → aa{sv}` | `id` (u), `name`, `description`, `kind` (`sink`/`source`), `state`, `default` (b). |
| `MediaControl` | `(s player, s action)` | `action`: `play_pause`, `play`, `pause`, `next`, `previous`, `stop`. Empty `player` = first MPRIS player. |
| `GetMedia` | `() → s` | Current media state, JSON (see `MediaChanged`). |
| `GetUsage` | `() → s` | Data usage report: `today`, `cycle`, `last30`. |
| `ResetUsage` | `(s scope)` | `scope` must be `usage`. |
| `SetConfig` | `(s json)` | Settings pushed by the extension: `poll_mode` (`auto`/`normal`/`custom`), `poll_custom_ms`, `net_iface`, `ping_host`, `public_ip`, `public_ip_url`, `usage_enabled`, `usage_cycle_day`, `media_enabled`, `fetch_remote_art`, `show_serials`, `alerts` (rules). Unknown keys are ignored. The daemon keeps nothing on disk. |
| `Refresh` | `(s what)` | `public_ip`, `caps` or `static`. |
| `RunPrivilegedSetup` | `(s action) → s` | `enable-power-readings`, `disable-power-readings`, `read-memory-details`. Runs `pkexec`, so the user sees the password prompt. Returns JSON `{ok, message}`. Never runs by itself. |

### `Subscribe` / `UpdateSubscription` options

| Key | Type | Meaning |
|---|---|---|
| `topics` | `as` | Any of `cpu`, `ram`, `gpu`, `net`, `media`. |
| `expanded` | `as` | Topics whose expensive extras are wanted (process lists, per-process GPU use, per-core detail, latency probes). Must be a subset of `topics`. |
| `interval_ms` | `u` | 250 … 60 000, default 1000. The effective interval also depends on the polling mode and on battery. |
| `audio_source` | `s` | Presence of this key turns on audio: `default` (monitor of the default output), `sink:<node.name>`, `input:default` or `input:<node.name>` (microphone). |
| `audio_bands` | `u` | Number of bands wanted (4 … 256, default 32). |
| `audio_fmin`, `audio_fmax` | `d` | Frequency range in Hz (default 30 … 16 000). |
| `audio_stereo` | `b` | When true `bands` is the left channel and `right` the right channel. |
| `audio_fps` | `u` | 10 … 60, default 60. |
| `audio_gain` | `d` | Manual sensitivity; `0` = automatic. |
| `audio_mode` | `s` | `"spectrum"` (default, FFT bands 0–255) or `"waveform"` (zero-crossing-stabilized PCM samples centered at 128). |
| `want_procs` | `b` | Include `procs` at low cadence (3 s) even without an expanded view. |
| `want_latency` | `b` | Run gentle latency probes (10 s) even without an expanded view. |
| `want_gpu_details` | `b` | Include extra live metrics (power, memory clock, encoder/decoder, PCIe) for already-awake GPUs without waking sleeping GPUs. |

## Signals

| Signal | Signature | Description |
|---|---|---|
| `Snapshot` | `(a{sv})` | One batched signal per tick. Keys: `ts` (`x`, unix ms), `cpu`, `ram`, `gpu`, `net`, `procs` (JSON strings; only topics that were due), `on_battery` (`"true"`/`"false"`). |
| `Spectrum` | `(s subscription, ay bands, ay right, a{sv} levels)` | Sent only while audio plays. `bands`/`right` are 0–255. `right` is empty unless stereo was requested. `levels` holds doubles: `bass`, `lowMid`, `highMid`, `treble`, `rms`, `peak`, `beat` (0–1), `silent` (1 = gated silence), `idle` (1 = capture stopped; one last all-zero frame is sent). |
| `MediaChanged` | `(a{sv})` | Key `state`: JSON `{present, player, identity, status, title, artist, album, length_us, position_us, art_path, can_next, can_prev, can_play_pause}`. Sent when the player, status or metadata changes, or after a seek. |
| `Alert` | `(a{sv})` | `rule`, `title`, `body`, `severity` (strings), `value`, `threshold` (doubles). |
| `CapabilitiesChanged` | `()` | Something about what is available changed (for example after the optional setup ran). |
| `AudioDevicesChanged` | `()` | The device list changed. |

## Topic payloads (JSON)

* **cpu**: `usage`, `user`, `system`, `iowait`, `threads[]`, `freq_mhz[]`, `avg_mhz`, `temp_package`,
  `temp_threads[]`, `temp_max`, `temp_crit`, `temp_source`, `load[3]`, `governor`, `epp`, `turbo`, `profile`,
  `throttle{available, active, count}`, `power_w` (`null` unless the opt-in is done); expanded adds
  `uptime_s`, `process_count`, `thread_count`.
* **ram**: bytes for `total`, `used`, `available`, `free`, `buffers`, `cached`, `shared`, swap, `zram[]`, `zswap{}`,
  `psi{some, full}`, `used_pct`, `swap_pct`.
* **gpu**: `gpus[]` and `prime_mode`. Each GPU has `id` (`pci:<address>`), `vendor`, `name`, `driver`,
  `runtime_status`, `state` (`active` / `sleeping` / `unavailable`), and while active `util`, `temp`,
  `vram_used`, `vram_total`, clocks, `power_w`, `throttle[]`, … A **sleeping GPU is never queried**: the
  daemon reads `power/runtime_status` first and does not touch NVML while it says `suspended`.
* **net**: `primary`, `kind`, `rx_bps`, `tx_bps`, `connected`, `gateway`, `interfaces[]`, `details` (from
  NetworkManager: Wi-Fi band/channel/rate/security/signal, addresses, DNS, VPN, metered), `latency`, `public_ip`.
* **procs** (only while an expanded CPU or RAM view is subscribed): `cpu[]` and `mem[]`, top five apps grouped by
  cgroup scope and `.desktop` file (`name`, `icon`, `cpu_pct`, `mem`, `mem_kind`).

## Metrics for `GetHistory`

`cpu.usage`, `cpu.temp`, `cpu.freq`, `cpu.power`, `ram.used_pct`, `ram.swap_pct`, `gpu.<id>.util`, `gpu.<id>.temp`,
`gpu.<id>.vram`, `net.rx`, `net.tx`. History is recorded while at least one client is subscribed; gaps are simply
missing points.

## Developer flags of the daemon

`--probe` capability report (JSON), `--dump` one snapshot, `--sysroot DIR` read `/proc` and `/sys` from a fixture tree,
`--mock` synthetic data, `-v` debug logging.
