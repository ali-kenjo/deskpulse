/** Deskpulse: desktop widgets drawn by GNOME Shell, fed by the deskpulsed daemon. */
/// <reference types="@girs/gjs/dom" />
/// <reference types="@girs/gnome-shell/ambient" />
/// <reference types="@girs/gnome-shell/extensions/global" />
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {DaemonClient, type Json, type Subscription} from './daemonClient.js';
import {EditController} from './edit.js';
import {LayoutManager} from './layout.js';
import {Prefs} from './settings.js';
import {
    CoverageWatcher, addKeybinding, connectMonitorsChanged, connectSessionMode, isLockScreen, notify, removeKeybinding,
} from './shellCompat.js';
import {BlurService} from './theme/blur.js';
import {ThemeManager} from './theme/theme.js';

export default class DeskpulseExtension extends Extension {
    private _prefs: Prefs | null = null;
    private _theme: ThemeManager | null = null;
    private _blur: BlurService | null = null;
    private _client: DaemonClient | null = null;
    private _layout: LayoutManager | null = null;
    private _edit: EditController | null = null;
    private _coverage: CoverageWatcher | null = null;
    private _alertSub: Subscription | null = null;
    private _unsubs: Array<() => void> = [];
    private _paused = false;
    private _timers: number[] = [];
    private _shortcutBound = false;

    override enable(): void {
        const settings = this.getSettings();
        const prefs = new Prefs(settings);
        const theme = new ThemeManager(prefs);
        const blur = new BlurService(theme, prefs);
        const client = new DaemonClient();
        const layout = new LayoutManager({prefs, theme, client, blur, gettext: s => this.gettext(s)});
        const edit = new EditController(layout, id => {
            prefs.setStr('focus-widget', id);
            this.openPreferences();
        });
        this._prefs = prefs;
        this._theme = theme;
        this._blur = blur;
        this._client = client;
        this._layout = layout;
        this._edit = edit;

        client.start();
        layout.init();
        layout.onChange = () => {
            edit.sync();
            this._coverage?.setActive(layout.hasVisualizers());
        };
        edit.sync();

        // Daemon data → widgets.
        this._unsubs.push(client.onSnapshot.add(d => layout.snapshot(d)));
        this._unsubs.push(client.onSpectrum.add(e => layout.spectrum(e.id, e.frame)));
        this._unsubs.push(client.onMedia.add(s => layout.media(s)));
        this._unsubs.push(client.onAlert.add(a => this._onAlert(a)));
        this._unsubs.push(client.onCapsChanged.add(() => void this._refreshStatics()));
        this._unsubs.push(client.onAvailability.add(up => {
            if (up) {
                this._pushConfig();
                void this._refreshStatics();
                layout.daemonAvailable();
            }
        }));
        this._pushConfig();

        // Monitors, theme and settings.
        this._unsubs.push(connectMonitorsChanged(() => layout.onMonitorsChanged()));
        this._unsubs.push(theme.onChanged(what => {
            if (what === 'wallpaper') layout.wallpaperChanged();
            else {
                layout.themeChanged();
                layout.reapplyAll();
            }
        }));
        // ThemeManager already watches theme, accent-override, card-opacity, blur-strength and card-border.
        prefs.onChanged(
            ['opacity', 'scale', 'temperature-unit', 'network-units', 'privacy-mode'],
            () => {
                layout.themeChanged();
                layout.reapplyAll();
            },
        );
        prefs.onChanged(['click-action'], () => layout.updateReactivity());
        prefs.onChanged(['audio-sensitivity', 'audio-fps', 'audio-source'], () => layout.audioSettingsChanged());
        prefs.onChanged(
            ['poll-mode', 'poll-custom-ms', 'net-interface', 'ping-host', 'public-ip', 'public-ip-url', 'usage-enabled', 'usage-cycle-day', 'media-enabled', 'fetch-remote-art', 'alert-rules-json', 'alerts-enabled'],
            () => {
                this._pushConfig();
                this._syncAlertSubscription();
            },
        );
        prefs.onChanged(['media-enabled'], () => layout.mediaSettingChanged());
        prefs.onChanged(['edit-mode'], () => edit.setEditMode(prefs.bool('edit-mode')));
        prefs.onChanged(['edit-shortcut'], () => this._bindShortcut());
        this._bindShortcut();

        // Visualizers stop drawing while a window completely covers them.
        this._coverage = new CoverageWatcher(() => layout.setCovered());
        this._coverage.setActive(layout.hasVisualizers());
        layout.setCovered();

        // Lock screen: pause the data streams so the daemon goes idle.
        this._unsubs.push(connectSessionMode(() => this._onSessionMode()));
        this._onSessionMode();
        this._syncAlertSubscription();
        void this._refreshStatics();
        if (prefs.bool('edit-mode')) edit.setEditMode(true);
        this._firstRun();
        // Test hook for scripts/dev-shell.sh only (never set in a normal session).
        if (GLib.getenv('DESKPULSE_DEV')) (globalThis as Record<string, unknown>)['__deskpulse'] = {layout, edit, prefs, client};
    }

    override disable(): void {
        for (const t of this._timers) GLib.source_remove(t);
        this._timers = [];
        if (this._shortcutBound) removeKeybinding('edit-shortcut');
        this._shortcutBound = false;
        this._coverage?.destroy();
        this._coverage = null;
        for (const u of this._unsubs) u();
        this._unsubs = [];
        this._alertSub?.close();
        this._alertSub = null;
        this._edit?.destroy();
        this._edit = null;
        this._layout?.destroy();
        this._layout = null;
        this._client?.destroy();
        this._client = null;
        this._blur?.destroy();
        this._blur = null;
        this._theme?.destroy();
        this._theme = null;
        this._prefs?.destroy();
        this._prefs = null;
        this._paused = false;
        delete (globalThis as Record<string, unknown>)['__deskpulse'];
    }

    private _bindShortcut(): void {
        const prefs = this._prefs;
        if (!prefs) return;
        if (this._shortcutBound) removeKeybinding('edit-shortcut');
        addKeybinding('edit-shortcut', prefs.gs, () => prefs.setBool('edit-mode', !prefs.bool('edit-mode')));
        this._shortcutBound = true;
    }

    private _pushConfig(): void {
        const p = this._prefs;
        const c = this._client;
        if (!p || !c) return;
        // Every rule is always sent with an explicit "enabled": the daemon must never be left with rules
        // that an earlier message switched off.
        let custom: Record<string, Record<string, unknown> | undefined> = {};
        const raw = p.str('alert-rules-json');
        if (raw) {
            try {
                const parsed: unknown = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') custom = parsed as typeof custom;
            } catch {
                custom = {};
            }
        }
        const on = p.bool('alerts-enabled');
        const alerts: Record<string, unknown> = {};
        for (const k of ['cpu_temp', 'gpu_temp', 'ram_pct', 'swap_pct', 'cpu_high', 'net_lost']) {
            alerts[k] = {...(custom[k] ?? {}), enabled: on && custom[k]?.['enabled'] !== false};
        }
        c.setConfig({
            poll_mode: p.str('poll-mode'),
            poll_custom_ms: p.int('poll-custom-ms'),
            net_iface: p.str('net-interface'),
            ping_host: p.str('ping-host'),
            public_ip: p.bool('public-ip'),
            public_ip_url: p.str('public-ip-url'),
            usage_enabled: p.bool('usage-enabled'),
            usage_cycle_day: p.int('usage-cycle-day'),
            media_enabled: p.bool('media-enabled'),
            fetch_remote_art: p.bool('fetch-remote-art'),
            show_serials: false,
            alerts,
        });
    }

    /** Alert rules need cpu/ram/gpu/net data even when no widget of that kind is on the desktop. */
    private _syncAlertSubscription(): void {
        const p = this._prefs;
        const c = this._client;
        if (!p || !c) return;
        const want = p.bool('alerts-enabled') && !this._paused;
        if (want && !this._alertSub) this._alertSub = c.subscribe({topics: ['cpu', 'ram', 'gpu', 'net'], intervalMs: 5000});
        else if (!want && this._alertSub) {
            this._alertSub.close();
            this._alertSub = null;
        }
    }

    private async _refreshStatics(): Promise<void> {
        const c = this._client;
        const l = this._layout;
        if (!c || !l || !c.available) return;
        try {
            const [statics, caps] = await Promise.all([c.getStaticInfo(), c.getCapabilities()]);
            l.setStatics(statics, caps);
        } catch (e) {
            console.warn(`Deskpulse: static info unavailable: ${e instanceof Error ? e.message : e}`);
        }
    }

    private _onAlert(a: Json): void {
        if (!this._prefs?.bool('alerts-enabled')) return;
        notify(String(a['title'] ?? 'Deskpulse'), String(a['body'] ?? ''));
    }

    private _onSessionMode(): void {
        const prefs = this._prefs;
        const layout = this._layout;
        if (!prefs || !layout) return;
        const lock = isLockScreen() && prefs.bool('pause-while-locked');
        if (lock === this._paused) return;
        this._paused = lock;
        for (const w of layout.widgets.values()) {
            if (lock) w.pause();
            else w.resume();
        }
        if (lock) this._coverage?.pause();
        else this._coverage?.resume();
        layout.layer.setLocked(lock);
        this._syncAlertSubscription();
    }

    private _firstRun(): void {
        const prefs = this._prefs;
        if (!prefs || prefs.bool('first-run-done')) return;
        prefs.setBool('first-run-done', true);
        const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
            this._timers = this._timers.filter(t => t !== id);
            notify(
                this.gettext('Deskpulse is ready'),
                this.gettext('Your widgets are on the right side of the desktop. Press Super+Alt+W to arrange them, or open Settings from the Extensions app to customise them.'),
            );
            return GLib.SOURCE_REMOVE;
        });
        this._timers.push(id);
    }
}
