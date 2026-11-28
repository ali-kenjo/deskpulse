# Contributing

Thanks for helping. Read `AGENTS.md` first: it has the architecture, the commands and the gotchas.

## Set up

```bash
sudo apt install libclang-dev clang libudev-dev libpipewire-0.3-dev libspa-0.2-dev pkg-config \
                 mutter-dev-bin nodejs npm gettext dbus-daemon xvfb
rustup toolchain install stable
make build
```

## Before you open a pull request

```bash
make lint     # clippy -D warnings, tsc, eslint --max-warnings 0
make test     # Rust unit and fixture tests, D-Bus integration tests on a private bus, TypeScript types
```

* Shell code never blocks: no synchronous file I/O, no subprocess per tick, no heavy maths. Data collection belongs in the daemon.
* All private or internal GNOME Shell API goes into `extension/src/shellCompat.ts`.
* A new sensor needs a fixture (`scripts/capture-fixture.py` or `scripts/make-synthetic-fixtures.py`) and a test.
  A missing sensor shows "Not available" with the reason and a hint; it never errors.
* The shell part is easiest to test in the throw-away nested shell: `HEADLESS=1 MOCK=1 DEVTOOLS=1 scripts/dev-shell.sh`.
* Conventional commits (`feat(daemon): …`, `fix(extension): …`).
* UI strings go through `_()` so they can be translated (`make pot`).

## Reporting a problem

Run `deskpulsed --probe` and attach the output. It lists what was detected and why a feature is missing.
