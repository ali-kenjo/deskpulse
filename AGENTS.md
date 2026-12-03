# AGENTS.md: Deskpulse

Desktop widgets for GNOME 50 on Wayland (Ubuntu 26.04). Source of truth for the product: `docs/SPEC.md`.
Decisions and their reasons: `docs/DECISIONS.md`. Machine facts used as fixtures: `docs/PROBE.md`.

## Architecture in one screen

```
deskpulsed (Rust, systemd user service, D-Bus activated)       GNOME Shell extension (TypeScript)
  collect/  cpu ram gpu net procs usage ping    --D-Bus-->      daemonClient.ts  (Gio, survives restarts)
  audio/    PipeWire capture → FFT/bands/beat                   layout.ts        (widgets, monitor setups)
  media.rs  MPRIS · nm.rs NetworkManager                        edit.ts          (drag, resize, snap, palette)
  engine.rs subscriptions, schedule, history, alerts            shellCompat.ts   (ALL private shell API)
  dbus.rs   io.github.ali_kenjo.Deskpulse1                      theme/  widgets/  viz/  prefs.ts (libadwaita)
```

The shell code only draws and handles input: no synchronous file I/O, no subprocess per tick, no heavy maths.
Everything that reads `/proc`, `/sys`, NVML or PipeWire lives in the daemon.

## Commands

| Task | Command |
|---|---|
| Build everything | `make build` |
| Tests (Rust, D-Bus integration, TS types) | `make test` |
| Lint (clippy `-D warnings`, tsc, eslint `--max-warnings 0`) | `make lint` |
| Development install into `~/.local` | `make install-user`, then log out and in |
| Remove it | `make uninstall-user` |
| `.deb` | `make deb` → `dist/deskpulse_<version>_amd64.deb` |
| Daemon capability report | `daemon/target/release/deskpulsed --probe` |
| Daemon with fake data | `deskpulsed --mock` (UI work, screenshots) |
| Daemon against a fixture tree | `deskpulsed --sysroot tests/fixtures/<name> --dump` |
| Throw-away nested shell | `HEADLESS=1 MOCK=1 DEVTOOLS=1 scripts/dev-shell.sh` (or without `HEADLESS` for a window) |
| Screenshot test | set `SCRIPT=file.sh`; inside it use the devtools bus `local.deskpulse.Devtools` (`Screenshot`, `Eval`, and real pointer input: `Click`, `Press`, `Move`, `Release`) |
| Shell regression test (real clicks: edit-mode buttons, drag, resize; visualizer recovery) | `make shell-test` (needs gnome-shell, not run in CI) |
| Settings window: no empty row or label, English and German | `scripts/check-prefs-labels.sh` (part of `make test`; needs a display, skipped without one) |
| Refresh translations | `make pot` |

Wayland cannot reload the shell: a real-session test needs a log out and in. Use the nested shell for everything else.
`scripts/dev-shell.sh` uses the `keyfile` GSettings backend in a temp dir, so it never touches your real settings.
With `DESKPULSE_DEV=1` the extension exposes `globalThis.__deskpulse` (layout, edit, prefs, client) for tests.

## Gotchas (learned the hard way)

* **Run external tools with `LC_ALL=C`**: `lscpu`, `wpctl`, `nmcli` print translated text. The daemon sets it itself.
* **hwmon by name, never by index** (`coretemp`, `k10temp`, `zenpower`); the `hwmonN` numbers change between boots.
* **Never wait for another process inside the engine loop.** The loop also sends the audio frames: UPower,
  NetworkManager and MPRIS players are asked in spawned tasks with a time limit (`engine.rs`, `media.rs`). A frozen
  player once stopped the visualizer completely.
* **zbus method handlers do not run on tokio.** `tokio::process`/`tokio::time` there panic with "no reactor running":
  spawn on `Iface::rt` (see `run_privileged_setup`).
* **`St.Button` recognises its click from the press event.** Never stop a press that started on a button in a parent's
  handler (edit mode did, and its buttons were dead).
* **Never swallow errors in a frame loop or timer.** GJS drops a timeout whose callback throws, and a "running" flag
  then stays true forever. `onFrame` catches, and a watchdog restarts a loop that stopped drawing.
* **Never touch a sleeping dGPU.** Read `/sys/bus/pci/devices/<addr>/power/runtime_status` first. NVML calls reset the
  autosuspend timer; see `collect/gpu.rs` for the idle back-off.
* **Never dlopen/dlclose libnvidia-ml repeatedly.** Each load leaks an eventfd; `Nvml::init()` loads it and dropping
  the handle unloads it. `collect/gpu.rs::pin_nvml_library` keeps it loaded. The leak once filled the 1024-fd limit
  after ~2 h and every reading failed. Check `ls /proc/$(pgrep -x deskpulsed)/fd | wc -l` stays flat.
* **Never join or block on the PipeWire thread from the engine loop** (`capture::Handle` drops without waiting).
* **RAPL `energy_uj` is root-only** (Platypus). Power readings are an opt-in through `deskpulse-helper` (pkexec).
* **`global.get_window_actors()` can be empty**; walk `global.window_group` (see `shellCompat.windowActors`).
* **Adwaita reads row titles, subtitles and group titles as Pango markup.** A bare `&` or `<` leaves the label
  EMPTY ("Time & Date" and twelve other rows were blank). In `prefs.ts` make rows with `plain()` and groups with
  `mkGroup()`. GJS does not apply construct properties in the order written, so `{use_markup: false, title}` is not enough.
* **xgettext only extracts literals written inside `_()` or `N_()`**, never `_(variable)`. In `prefs.ts` the row
  helpers (`mkSwitch`, `mkSpin`, `mkChoiceRow`, `mkEntry`, `actionRow`, `this.page`) call `_()` themselves, so pass
  them `N_('…')`, and mark table entries (`OPTIONS`, choice lists, presets) with `N_('…')` too. Unmarked text stays
  English ("Show temperature" did, for most of the window). After `make pot`, run
  `msgmerge --update --backup=none po/de.po po/deskpulse.pot` and check every `#, fuzzy` guess: it matched "RAM"
  to "VRAM" and "deskpulsed" to "Deskpulse ist bereit".
* **St CSS** supports one `box-shadow` only, and no `clip-path`. `background-image` is clipped by `border-radius`.
* **`St.DrawingArea.get_surface_size()` works only inside `repaint`.** Use the allocation box elsewhere.
* **BinLayout alignment needs `x_expand`/`y_expand`** on the child.
* **Triple-slash references, not `import '@girs/…'`** for ambient types, so the compiled JS has no stray imports.
* **TypeScript import paths end in `.js`** (Bundler resolution); the build output is plain ES modules.
* **zbus 6**: `Proxy::get_property::<OwnedValue>` then convert; `PropertiesProxy::builder().destination().path().build()`
  are infallible until `build`.
* **PipeWire**: `target.object` is feature-gated in `pipewire-rs`; use the string key. Streams use `StreamRc`.
* Shell code must never import Gtk/Gdk/Adw; prefs code must never import St/Clutter/Shell/Meta (ESLint enforces it).
* The Opaline project that lived beside this one is deleted; nothing of it is reused.

## Layout of the repo

`daemon/` Rust crate · `extension/` TypeScript (`src/`, `schemas/`, `stylesheet.css`, `metadata.json`) ·
`packaging/` systemd unit, D-Bus service, polkit policy, root helper, Debian control files · `tests/fixtures/` sysfs/procfs
trees · `docs/` spec, API, decisions, performance, acceptance · `scripts/` dev shell, screenshots · `po/` translations.

## Conventions

Conventional commits (`feat(daemon): …`, `fix(extension): …`). The commit identity is `ali-kenjo` with the GitHub
no-reply address; no co-author trailers. Shipped code has no stubs, TODOs or fake data; fake data exists only behind
`--mock`.
