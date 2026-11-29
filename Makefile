# Deskpulse build, test and packaging. `make help` lists the targets.
SHELL       := /bin/bash
UUID        := deskpulse@ali-kenjo.github.io
VERSION     := $(shell sed -n 's/^version = "\(.*\)"/\1/p' daemon/Cargo.toml | head -1)
PREFIX      ?= /usr
EXT_BUILD   := extension/build
USER_BIN    := $(HOME)/.local/bin
USER_EXT    := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
USER_SYSTEMD:= $(HOME)/.config/systemd/user
USER_DBUS   := $(HOME)/.local/share/dbus-1/services
DEB_DIR     := dist/deb-root
DEB_FILE    := dist/deskpulse_$(VERSION)_amd64.deb
EXT_DEB     := $(DEB_DIR)$(PREFIX)/share/gnome-shell/extensions/$(UUID)

.PHONY: help build daemon extension test daemon-test shell-test lint install-user uninstall-user deb dev-shell screenshots pot locale clean

help:
	@echo "build          build the daemon (release) and the extension"
	@echo "test           Rust tests, daemon integration tests, extension type check"
	@echo "shell-test     real-click regression test in a headless nested GNOME Shell (needs gnome-shell)"
	@echo "lint           clippy, tsc and eslint (no warnings allowed)"
	@echo "install-user   development install into ~/.local (daemon, extension, D-Bus and systemd files)"
	@echo "uninstall-user remove the development install"
	@echo "deb            build $(DEB_FILE)"
	@echo "dev-shell      nested GNOME Shell with the extension (needs mutter-dev-bin); HEADLESS=1 MOCK=1 also work"
	@echo "screenshots    README screenshots and GIF, recorded headless with --mock"
	@echo "pot            refresh po/deskpulse.pot"

build: daemon extension

daemon:
	cd daemon && cargo build --release

extension: extension/node_modules
	cd extension && npx tsc
	glib-compile-schemas --strict extension/schemas

extension/node_modules: extension/package.json
	cd extension && npm install --no-audit --no-fund
	@touch $@

test: daemon-test extension
	cd extension && npx tsc --noEmit

daemon-test:
	cd daemon && cargo test
	# The integration tests need a private session bus.
	cd daemon && dbus-run-session --config-file=tests/dbus/session.conf -- env DESKPULSE_PRIVATE_BUS=1 cargo test --test api -- --test-threads=1

shell-test: build
	scripts/test-shell.sh

lint: extension
	cd daemon && cargo clippy --all-targets -- -D warnings
	cd extension && npx tsc --noEmit && npx eslint src --max-warnings 0

# ------------------------------------------------------------------ development install

install-user: build locale
	install -Dm755 daemon/target/release/deskpulsed $(USER_BIN)/deskpulsed
	install -d $(USER_SYSTEMD) $(USER_DBUS)
	sed 's|@BINDIR@|$(USER_BIN)|' packaging/systemd/deskpulsed.service > $(USER_SYSTEMD)/deskpulsed.service
	sed 's|@BINDIR@|$(USER_BIN)|' packaging/dbus/io.github.ali_kenjo.Deskpulse1.service.in > $(USER_DBUS)/io.github.ali_kenjo.Deskpulse1.service
	$(RM) -r $(USER_EXT)
	install -d $(USER_EXT)/schemas
	cp -r $(EXT_BUILD)/. $(USER_EXT)/
	install -m644 extension/metadata.json extension/stylesheet.css $(USER_EXT)/
	install -m644 extension/schemas/*.xml extension/schemas/gschemas.compiled $(USER_EXT)/schemas/
	if [ -d extension/locale ]; then cp -r extension/locale $(USER_EXT)/; fi
	systemctl --user daemon-reload || true
	@echo
	@echo "Installed. Log out and back in (GNOME cannot reload extensions on Wayland), then:"
	@echo "  gnome-extensions enable $(UUID)"

uninstall-user:
	-systemctl --user stop deskpulsed.service
	$(RM) $(USER_BIN)/deskpulsed $(USER_SYSTEMD)/deskpulsed.service $(USER_DBUS)/io.github.ali_kenjo.Deskpulse1.service
	$(RM) -r $(USER_EXT)
	-systemctl --user daemon-reload

# ------------------------------------------------------------------ translations

POT_SOURCES := $(shell find extension/src -name '*.ts' | sort)

po/deskpulse.pot: $(POT_SOURCES)
	xgettext --from-code=UTF-8 --language=JavaScript --keyword=_ --keyword=gettext --keyword=ngettext:1,2 \
	  --package-name=deskpulse --package-version=$(VERSION) --copyright-holder="Ali Kenjo" \
	  --msgid-bugs-address=https://github.com/ali-kenjo/deskpulse/issues -o $@ $(POT_SOURCES)

pot: po/deskpulse.pot

locale:
	$(RM) -r extension/locale
	@for f in po/*.po; do \
	  [ -e "$$f" ] || continue; l=$$(basename $$f .po); \
	  install -d extension/locale/$$l/LC_MESSAGES; \
	  msgfmt -o extension/locale/$$l/LC_MESSAGES/deskpulse.mo $$f; \
	done

# ------------------------------------------------------------------ .deb

deb: build locale
	$(RM) -r $(DEB_DIR)
	mkdir -p $(DEB_DIR)/DEBIAN dist
	install -Dm755 daemon/target/release/deskpulsed $(DEB_DIR)$(PREFIX)/bin/deskpulsed
	install -d $(DEB_DIR)$(PREFIX)/lib/systemd/user $(DEB_DIR)$(PREFIX)/share/dbus-1/services
	sed 's|@BINDIR@|$(PREFIX)/bin|' packaging/systemd/deskpulsed.service > $(DEB_DIR)$(PREFIX)/lib/systemd/user/deskpulsed.service
	sed 's|@BINDIR@|$(PREFIX)/bin|' packaging/dbus/io.github.ali_kenjo.Deskpulse1.service.in > $(DEB_DIR)$(PREFIX)/share/dbus-1/services/io.github.ali_kenjo.Deskpulse1.service
	chmod 0644 $(DEB_DIR)$(PREFIX)/lib/systemd/user/deskpulsed.service $(DEB_DIR)$(PREFIX)/share/dbus-1/services/io.github.ali_kenjo.Deskpulse1.service
	install -d $(EXT_DEB)/schemas
	cp -r $(EXT_BUILD)/. $(EXT_DEB)/
	install -m644 extension/metadata.json extension/stylesheet.css $(EXT_DEB)/
	install -m644 extension/schemas/*.xml extension/schemas/gschemas.compiled $(EXT_DEB)/schemas/
	if [ -d extension/locale ]; then cp -r extension/locale $(EXT_DEB)/; fi
	install -Dm644 extension/schemas/org.gnome.shell.extensions.deskpulse.gschema.xml $(DEB_DIR)$(PREFIX)/share/glib-2.0/schemas/org.gnome.shell.extensions.deskpulse.gschema.xml
	install -Dm755 packaging/deskpulse-helper $(DEB_DIR)$(PREFIX)/libexec/deskpulse-helper
	install -Dm644 packaging/polkit/io.github.ali_kenjo.Deskpulse.policy $(DEB_DIR)$(PREFIX)/share/polkit-1/actions/io.github.ali_kenjo.Deskpulse.policy
	install -Dm644 packaging/debian/copyright $(DEB_DIR)$(PREFIX)/share/doc/deskpulse/copyright
	install -d $(DEB_DIR)$(PREFIX)/share/man/man1 && gzip -9n < packaging/debian/deskpulsed.1 > $(DEB_DIR)$(PREFIX)/share/man/man1/deskpulsed.1.gz && chmod 644 $(DEB_DIR)$(PREFIX)/share/man/man1/deskpulsed.1.gz
	install -Dm644 README.md $(DEB_DIR)$(PREFIX)/share/doc/deskpulse/README.md
	install -Dm644 docs/DBUS_API.md $(DEB_DIR)$(PREFIX)/share/doc/deskpulse/DBUS_API.md
	install -Dm644 docs/dbus/io.github.ali_kenjo.Deskpulse1.xml $(DEB_DIR)$(PREFIX)/share/dbus-1/interfaces/io.github.ali_kenjo.Deskpulse1.xml
	sed 's|@VERSION@|$(VERSION)|' packaging/debian/changelog.in | gzip -9n > $(DEB_DIR)$(PREFIX)/share/doc/deskpulse/changelog.gz && chmod 644 $(DEB_DIR)$(PREFIX)/share/doc/deskpulse/changelog.gz
	install -Dm644 CHANGELOG.md $(DEB_DIR)$(PREFIX)/share/doc/deskpulse/CHANGELOG.md
	find $(DEB_DIR) -type d -exec chmod 755 {} + && find $(DEB_DIR)/usr -type f -exec chmod go-w {} +
	sed -e 's|@VERSION@|$(VERSION)|' -e "s|@SIZE@|$$(du -sk $(DEB_DIR) | cut -f1)|" packaging/debian/control.in > $(DEB_DIR)/DEBIAN/control
	install -m755 packaging/debian/postinst packaging/debian/postrm packaging/debian/prerm $(DEB_DIR)/DEBIAN/
	cd $(DEB_DIR) && find usr -type f -print0 | sort -z | xargs -0 md5sum > DEBIAN/md5sums
	dpkg-deb --root-owner-group --build $(DEB_DIR) $(DEB_FILE)
	@echo "Built $(DEB_FILE)"

# ------------------------------------------------------------------ nested shell

dev-shell: extension
	scripts/dev-shell.sh

screenshots: build
	scripts/screenshots.sh

clean:
	cd daemon && cargo clean
	$(RM) -r extension/build dist
