/** Settings window (libadwaita). Never imports St or Clutter. */
/// <reference types="@girs/gjs/dom" />
/// <reference types="@girs/gnome-shell/extensions/prefs" />
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {BUS_NAME, INTERFACE_NAME, OBJECT_PATH, WIDGET_TYPES, type WidgetType} from './constants.js';
import {Prefs, type WidgetRecord} from './settings.js';
import {normalizeAngle, shouldSwapAspect} from './viz/rotation.js';

type Choice = [string, string];

const GRAPH_MINUTES: Choice[] = [['1', '1 minute'], ['5', '5 minutes'], ['15', '15 minutes'], ['60', '60 minutes']];

const VIZ_DESIGNS: Choice[] = [
    ['pillars', 'Pillars (bars)'],
    ['silk', 'Silk (fabric waves)'],
    ['halo', 'Halo (radial cover)'],
    ['aurora', 'Aurora (ambient ribbons)'],
    ['oscilloscope', 'Oscilloscope (live waveform)'],
    ['soundwave', 'Soundwave (scrolling waveform)'],
];

const VARIANTS_BY_DESIGN: Record<string, Choice[]> = {
    pillars: [['rise', 'Rise'], ['mirror', 'Mirror'], ['led', 'LED']],
    silk: [['single', 'Single'], ['stereo', 'Stereo Lens']],
    halo: [['spokes', 'Spokes'], ['ring', 'Ring']],
    aurora: [['card', 'Card'], ['edge', 'Edge strip']],
    oscilloscope: [['line', 'Line (classic scope)'], ['dual', 'Stereo Dual'], ['fill', 'Liquid Fill']],
    soundwave: [['mirror', 'Mirror Tape'], ['mountain', 'Smooth Horizon']],
};

const DESIGN_VARIANTS: Record<string, string> = {
    pillars: 'rise',
    silk: 'single',
    halo: 'spokes',
    aurora: 'card',
    oscilloscope: 'line',
    soundwave: 'mirror',
};

const ORIENTATION_PRESETS: Choice[] = [
    ['0', '0° — Normal (Bottom)'],
    ['90', '90° — Vertical (Left edge)'],
    ['180', '180° — Flipped (Top / hanging)'],
    ['270', '270° — Vertical (Right edge)'],
    ['custom', 'Custom angle'],
];

interface SurfacePreset {
    id: string;
    label: string;
    theme: 'frosted' | 'native';
    cardOpacity: number;
    blur: number;
    border: boolean;
}

const SURFACE_PRESETS: SurfacePreset[] = [
    {id: 'airy', label: 'Airy Glass (recommended)', theme: 'frosted', cardOpacity: 18, blur: 45, border: true},
    {id: 'clear', label: 'Clear / Floating (no background)', theme: 'frosted', cardOpacity: 0, blur: 0, border: false},
    {id: 'frosted', label: 'Frosted Glass (rich blur)', theme: 'frosted', cardOpacity: 34, blur: 75, border: true},
    {id: 'native', label: 'Native GNOME', theme: 'native', cardOpacity: 92, blur: 0, border: true},
];

interface OptSpec {
    key: string;
    label: string;
    kind: 'bool' | 'choice' | 'number' | 'text' | 'tri-bool';
    def: unknown;
    choices?: Choice[];
    min?: number;
    max?: number;
    step?: number;
    subtitle?: string;
}

const COMMON: OptSpec[] = [
    {key: 'bg-opacity', label: 'Background opacity (%, −1 = follow global)', kind: 'number', def: -1, min: -1, max: 100, step: 5, subtitle: '0 % makes this card completely clear while keeping text sharp'},
    {key: 'show-border', label: 'Card border & shadow', kind: 'tri-bool', def: 'auto'},
    {key: 'opacity', label: 'Content opacity (%)', kind: 'number', def: 100, min: 20, max: 100, step: 5},
];

function graphOpt(): OptSpec {
    return {key: 'graph-minutes', label: 'Graph covers', kind: 'choice', def: 5, choices: GRAPH_MINUTES};
}

const OPTIONS: Record<WidgetType, OptSpec[]> = {
    cpu: [
        {key: 'show-model', label: 'Show CPU model', kind: 'bool', def: true, subtitle: 'Display the processor name on the desktop card'},
        {key: 'show-temp', label: 'Show temperature', kind: 'bool', def: true},
        {key: 'show-clock', label: 'Show clock speed', kind: 'bool', def: true},
        {key: 'show-split', label: 'Show User / System / I/O bar', kind: 'bool', def: true},
        {key: 'show-cores', label: 'Show per-thread activity bars', kind: 'bool', def: true},
        {key: 'show-meta', label: 'Show load, uptime, governor & process counts', kind: 'bool', def: true},
        {key: 'show-procs', label: 'Show top apps on large cards', kind: 'bool', def: true},
        {key: 'show-graph', label: 'Show history graph', kind: 'bool', def: true},
        graphOpt(),
        {key: 'warn-cpu_temp', label: 'Temperature warning (°C, 0 = automatic)', kind: 'number', def: 0, min: 0, max: 130, step: 1},
        {key: 'crit-cpu_temp', label: 'Temperature critical (°C, 0 = automatic)', kind: 'number', def: 0, min: 0, max: 130, step: 1},
        {key: 'warn-cpu_high', label: 'Usage warning (%)', kind: 'number', def: 0, min: 0, max: 100, step: 1, subtitle: '0 = default (80)'},
        {key: 'crit-cpu_high', label: 'Usage critical (%)', kind: 'number', def: 0, min: 0, max: 100, step: 1, subtitle: '0 = default (95)'},
    ],
    ram: [
        {key: 'show-breakdown', label: 'Show available, cache, shared & swap grid', kind: 'bool', def: true},
        {key: 'show-hw', label: 'Show memory spec & PSI pressure', kind: 'bool', def: true},
        {key: 'show-procs', label: 'Show top apps on large cards', kind: 'bool', def: true},
        {key: 'show-swap', label: 'Show swap (compact cards)', kind: 'bool', def: true},
        {key: 'show-graph', label: 'Show history graph', kind: 'bool', def: true},
        graphOpt(),
        {key: 'warn-ram_pct', label: 'Usage warning (%)', kind: 'number', def: 0, min: 0, max: 100, step: 1, subtitle: '0 = default (80)'},
        {key: 'crit-ram_pct', label: 'Usage critical (%)', kind: 'number', def: 0, min: 0, max: 100, step: 1, subtitle: '0 = default (92)'},
    ],
    gpu: [
        {key: 'gpu-layout', label: 'Multi-GPU layout', kind: 'choice', def: 'stacked', choices: [['stacked', 'Stacked (all GPUs visible)'], ['tabs', 'Tabs (one GPU at a time)']]},
        {key: 'show-temp', label: 'Show temperature', kind: 'bool', def: true},
        {key: 'show-clock', label: 'Show clock speed', kind: 'bool', def: true},
        {key: 'show-details', label: 'Show power, memory clock & link details', kind: 'bool', def: true},
        {key: 'show-graph', label: 'Show history graph', kind: 'bool', def: true},
        graphOpt(),
        {key: 'gpu-ids', label: 'GPUs to show', kind: 'text', def: '', subtitle: 'Comma-separated ids such as pci:0000:01:00.0; empty shows all'},
        {key: 'warn-gpu_temp', label: 'Temperature warning (°C, 0 = automatic)', kind: 'number', def: 0, min: 0, max: 130, step: 1},
        {key: 'crit-gpu_temp', label: 'Temperature critical (°C, 0 = automatic)', kind: 'number', def: 0, min: 0, max: 130, step: 1},
    ],
    clock: [
        {key: 'style', label: 'Style', kind: 'choice', def: 'digital', choices: [['digital', 'Digital'], ['analog', 'Analog']]},
        {key: 'hour-format', label: 'Hours', kind: 'choice', def: 'system', choices: [['system', 'Follow GNOME'], ['24', '24-hour'], ['12', '12-hour']]},
        {key: 'seconds', label: 'Show seconds', kind: 'bool', def: false},
        {key: 'week-number', label: 'Show ISO week number', kind: 'bool', def: true},
        {key: 'show-calendar', label: 'Show mini month calendar', kind: 'bool', def: true},
        {key: 'show-world-clocks', label: 'Show world clocks on desktop card', kind: 'bool', def: true},
        {key: 'second-hand', label: 'Analog second hand', kind: 'bool', def: true},
        {key: 'smooth-seconds', label: 'Smooth second hand (otherwise it ticks)', kind: 'bool', def: false},
        {key: 'world-clocks', label: 'World clocks', kind: 'text', def: '', subtitle: 'Empty uses the cities from GNOME Clocks. Or list Name=Zone, e.g. Tokyo=Asia/Tokyo, New York=America/New_York'},
    ],
    visualizer: [
        // Design, Variant, Orientation & Rotation are built with linked rows in widgetPage().
        {key: 'color-mode', label: 'Colours', kind: 'choice', def: 'accent', choices: [['accent', 'Accent'], ['spectrum', 'Spectrum'], ['album', 'Album art']]},
        {key: 'show-info-bar', label: 'Show compact now-playing bar', kind: 'bool', def: true, subtitle: 'Non-clickable track title, artist & progress bar when media plays'},
        {key: 'source', label: 'Audio source', kind: 'text', def: '', subtitle: 'default, sink:NODE_NAME or input:NODE_NAME; empty uses the audio default'},
        {key: 'sensitivity', label: 'Sensitivity (0 = automatic)', kind: 'number', def: 0, min: 0, max: 8, step: 0.1},
        {key: 'smooth', label: 'Snappy ↔ Smooth (0.6 – 1.6)', kind: 'number', def: 1, min: 0.6, max: 1.6, step: 0.1},
        {key: 'fmin', label: 'Lowest frequency (Hz)', kind: 'number', def: 30, min: 20, max: 2000, step: 10},
        {key: 'fmax', label: 'Highest frequency (Hz)', kind: 'number', def: 16000, min: 500, max: 20000, step: 100},
        {key: 'fps', label: 'Frame-rate cap', kind: 'choice', def: 30, choices: [['15', '15 fps (lightest)'], ['30', '30 fps'], ['60', '60 fps (heaviest)']]},
        {key: 'now-playing', label: 'Show now playing in the expanded view', kind: 'bool', def: true},
        {key: 'edge', label: 'Aurora edge strip position', kind: 'choice', def: 'bottom', choices: [['bottom', 'Bottom edge'], ['top', 'Top edge'], ['left', 'Left edge'], ['right', 'Right edge']]},
    ],
    network: [
        {key: 'show-details', label: 'Show link specs & IP address', kind: 'bool', def: true},
        {key: 'show-latency', label: 'Show live gateway & host latency', kind: 'bool', def: true},
        {key: 'show-usage', label: 'Show today & monthly data usage', kind: 'bool', def: true},
        {key: 'show-graph', label: 'Show history graph', kind: 'bool', def: true},
        graphOpt(),
    ],
};

const TYPE_TITLES: Record<WidgetType, string> = {
    cpu: 'CPU', ram: 'RAM', gpu: 'GPU', clock: 'Time & Date', visualizer: 'Sound', network: 'Network',
};

const TYPE_ICONS: Record<WidgetType, string> = {
    cpu: 'utilities-system-monitor-symbolic', ram: 'drive-harddisk-symbolic', gpu: 'video-display-symbolic',
    clock: 'preferences-system-time-symbolic', visualizer: 'audio-x-generic-symbolic', network: 'network-wireless-symbolic',
};

const ALERT_RULES: Array<{key: string; label: string; unit: string; hasThreshold: boolean}> = [
    {key: 'cpu_temp', label: 'CPU temperature', unit: '°C', hasThreshold: true},
    {key: 'gpu_temp', label: 'GPU temperature', unit: '°C', hasThreshold: true},
    {key: 'ram_pct', label: 'Memory used', unit: '%', hasThreshold: true},
    {key: 'swap_pct', label: 'Swap used', unit: '%', hasThreshold: true},
    {key: 'cpu_high', label: 'CPU staying high', unit: '%', hasThreshold: true},
    {key: 'net_lost', label: 'Network lost', unit: '', hasThreshold: false},
];

const ALERT_DEFAULTS: Record<string, {threshold: number; duration_s: number; hysteresis: number; cooldown_s: number}> = {
    cpu_temp: {threshold: 0, duration_s: 10, hysteresis: 5, cooldown_s: 300},
    gpu_temp: {threshold: 0, duration_s: 10, hysteresis: 5, cooldown_s: 300},
    ram_pct: {threshold: 92, duration_s: 30, hysteresis: 5, cooldown_s: 600},
    swap_pct: {threshold: 80, duration_s: 30, hysteresis: 10, cooldown_s: 600},
    cpu_high: {threshold: 95, duration_s: 60, hysteresis: 10, cooldown_s: 900},
    net_lost: {threshold: 1, duration_s: 15, hysteresis: 0, cooldown_s: 120},
};

// ------------------------------------------------------------------ helpers
//
// Adwaita reads row titles, subtitles and group titles as Pango markup. A bare “&” or “<” (as in “Time & Date”)
// fails to parse and the label stays EMPTY. Every row gets its texts through plain(), which turns markup off first
// (GJS does not apply construct properties in the order written, so `{use_markup: false, title}` is not enough).
// Group texts, which have no such switch, are escaped by mkGroup(). extension/tests/prefs-labels.js checks it all.

function plain<T extends Adw.PreferencesRow>(row: T, title: string, subtitle?: string): T {
    row.use_markup = false;
    row.title = title;
    if (subtitle) (row as unknown as {subtitle: string}).subtitle = subtitle;
    return row;
}

function mkGroup(title?: string, description?: string): Adw.PreferencesGroup {
    const g = new Adw.PreferencesGroup();
    if (title) g.title = GLib.markup_escape_text(title, -1);
    if (description) g.description = GLib.markup_escape_text(description, -1);
    return g;
}

function mkChoiceRow(title: string, subtitle: string | undefined, items: Choice[], current: string, onChange: (v: string) => void): Adw.ComboRow {
    const row = plain(new Adw.ComboRow({model: Gtk.StringList.new(items.map(i => _(i[1])))}), _(title), subtitle && _(subtitle));
    const idx = Math.max(0, items.findIndex(i => i[0] === current));
    row.selected = idx;
    row.connect('notify::selected', () => {
        const it = items[row.selected];
        if (it) onChange(it[0]);
    });
    return row;
}

function mkSpin(title: string, subtitle: string | undefined, value: number, min: number, max: number, step: number, onChange: (v: number) => void): Adw.SpinRow {
    const digits = step < 1 ? 1 : 0;
    const row = plain(new Adw.SpinRow({
        adjustment: new Gtk.Adjustment({lower: min, upper: max, step_increment: step, page_increment: step * 10, value}),
        digits,
    }), _(title), subtitle && _(subtitle));
    row.connect('notify::value', () => onChange(row.value));
    return row;
}

function mkSwitch(title: string, subtitle: string | undefined, active: boolean, onChange: (v: boolean) => void): Adw.SwitchRow {
    const row = plain(new Adw.SwitchRow({active}), _(title), subtitle && _(subtitle));
    row.connect('notify::active', () => onChange(row.active));
    return row;
}

function mkEntry(title: string, text: string, onChange: (v: string) => void, subtitle?: string): Adw.EntryRow {
    const row = plain(new Adw.EntryRow({text, show_apply_button: true}), _(title));
    row.connect('apply', () => onChange(row.text));
    if (subtitle) row.tooltip_text = _(subtitle);
    return row;
}

function actionRow(title: string, subtitle: string | undefined, button: string, cb: (b: Gtk.Button) => void): Adw.ActionRow {
    const row = plain(new Adw.ActionRow(), _(title), subtitle && _(subtitle));
    const b = new Gtk.Button({label: _(button), valign: Gtk.Align.CENTER});
    b.connect('clicked', () => cb(b));
    row.add_suffix(b);
    row.activatable_widget = b;
    return row;
}

function daemonCall(
    method: string,
    params: GLib.Variant | null,
    replyType: string | null,
    timeoutMs = 15000,
    cancellable: Gio.Cancellable | null = null,
): Promise<GLib.Variant> {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(
            BUS_NAME, OBJECT_PATH, INTERFACE_NAME, method, params,
            replyType ? new GLib.VariantType(replyType) : null, Gio.DBusCallFlags.NONE, timeoutMs, cancellable,
            (conn, res) => {
                try {
                    resolve((conn as Gio.DBusConnection).call_finish(res));
                } catch (e) {
                    reject(e);
                }
            },
        );
    });
}

/** Per-widget options live inside the layout JSON that the shell watches. */
class LayoutEditor {
    private readonly _prefs: Prefs;

    constructor(prefs: Prefs) {
        this._prefs = prefs;
    }

    records(): WidgetRecord[] {
        const f = this._prefs.readLayout();
        return (f.last ? f.setups[f.last] : undefined) ?? [];
    }

    setOpt(id: string, key: string, value: unknown): void {
        const f = this._prefs.readLayout();
        const list = f.last ? f.setups[f.last] : undefined;
        const rec = list?.find(r => r.id === id);
        if (!rec) return;
        const prevDeg = typeof rec.opts['rotation'] === 'number' ? rec.opts['rotation'] : 0;
        if (value === undefined) delete rec.opts[key];
        else rec.opts[key] = value;

        if (key === 'design') {
            rec.opts['variant'] = DESIGN_VARIANTS[String(value)] ?? 'rise';
            if (value === 'halo') rec.opts['color-mode'] = 'album';
            if (value === 'aurora') delete rec.opts['edge'];
            const dim = ({
                pillars: [328, 144],
                silk: [328, 144],
                halo: [360, 360],
                aurora: [328, 144],
                oscilloscope: [328, 144],
                soundwave: [328, 144],
            } as Record<string, [number, number]>)[String(value)];
            if (dim) {
                const rot = typeof rec.opts['rotation'] === 'number' ? rec.opts['rotation'] : 0;
                const vert = shouldSwapAspect(0, rot) && value !== 'halo';
                rec.w = vert ? dim[1] : dim[0];
                rec.h = vert ? dim[0] : dim[1];
            }
        } else if (key === 'rotation' && typeof value === 'number') {
            const deg = normalizeAngle(value);
            rec.opts['rotation'] = deg;
            const isHalo = rec.opts['design'] === 'halo';
            const isEdge = rec.opts['design'] === 'aurora' && rec.opts['variant'] === 'edge';
            if (!isHalo && !isEdge && shouldSwapAspect(prevDeg, deg)) {
                const w = rec.w;
                rec.w = rec.h;
                rec.h = w;
            }
        }
        this._prefs.writeLayout(f);
    }
}

// ------------------------------------------------------------------ pages

export default class DeskpulsePreferences extends ExtensionPreferences {
    private _timers = new Set<number>();
    private _cancel: Gio.Cancellable | null = null;
    private _closed = false;

    private addTimer(id: number): number {
        this._timers.add(id);
        return id;
    }

    private clearTimer(id: number): void {
        if (id && this._timers.has(id)) {
            GLib.source_remove(id);
            this._timers.delete(id);
        }
    }

    override async fillPreferencesWindow(window: Adw.PreferencesWindow): Promise<void> {
        this._closed = false;
        this._cancel?.cancel();
        this._cancel = new Gio.Cancellable();
        const settings = this.getSettings();
        const prefs = new Prefs(settings);
        const editor = new LayoutEditor(prefs);
        const focus = prefs.str('focus-widget');
        window.set_default_size(780, 760);
        window.set_search_enabled(true);

        window.add(this.generalPage(prefs));
        window.add(this.layoutPage(prefs));
        for (const t of WIDGET_TYPES) window.add(this.widgetPage(t, editor, focus));
        window.add(this.audioPage(prefs));
        window.add(this.networkPage(prefs));
        window.add(this.alertsPage(prefs));
        window.add(this.privacyPage(prefs));
        window.add(this.diagnosticsPage(prefs, window));
        window.add(this.aboutPage());

        if (focus) {
            const type = focus.split('-')[0] as WidgetType;
            if ((WIDGET_TYPES as readonly string[]).includes(type)) window.set_visible_page_name(`widget-${type}`);
            prefs.setStr('focus-widget', '');
        }
        window.connect('close-request', () => {
            this._closed = true;
            this._cancel?.cancel();
            this._cancel = null;
            for (const id of this._timers) GLib.source_remove(id);
            this._timers.clear();
            prefs.destroy();
            return false;
        });
    }

    private page(name: string, title: string, icon: string): Adw.PreferencesPage {
        return new Adw.PreferencesPage({name, title: _(title), icon_name: icon});
    }

    private generalPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('general', 'General', 'preferences-system-symbolic');
        const look = mkGroup(_('Look & Transparency'));

        let syncing = false;
        const matchPreset = (): string => {
            const t = prefs.str('theme');
            const op = prefs.int('card-opacity');
            const bl = prefs.int('blur-strength');
            const bd = prefs.bool('card-border');
            const hit = SURFACE_PRESETS.find(p => p.theme === t && p.cardOpacity === op && p.blur === bl && p.border === bd);
            return hit ? hit.id : 'custom';
        };

        const presetChoices: Choice[] = [...SURFACE_PRESETS.map((p): Choice => [p.id, p.label]), ['custom', 'Custom']];
        const presetRow = mkChoiceRow('Surface style', 'One-click presets for transparency and glass blur; fine-tune below.', presetChoices, matchPreset(), id => {
            if (syncing) return;
            const p = SURFACE_PRESETS.find(x => x.id === id);
            if (!p) return;
            syncing = true;
            prefs.setStr('theme', p.theme);
            prefs.gs.set_int('card-opacity', p.cardOpacity);
            prefs.gs.set_int('blur-strength', p.blur);
            prefs.setBool('card-border', p.border);
            themeRow.selected = p.theme === 'native' ? 1 : 0;
            bgOpRow.value = p.cardOpacity;
            blurRow.value = p.blur;
            borderRow.active = p.border;
            syncing = false;
        });
        const syncPreset = () => {
            if (syncing) return;
            syncing = true;
            const id = matchPreset();
            presetRow.selected = Math.max(0, presetChoices.findIndex(c => c[0] === id));
            syncing = false;
        };

        const themeRow = mkChoiceRow('Theme', 'Frosted Glass blurs the wallpaper underneath; Native GNOME uses Adwaita card styling.', [['frosted', 'Frosted Glass'], ['native', 'Native GNOME']], prefs.str('theme'), v => {
            if (syncing) return;
            prefs.setStr('theme', v);
            syncPreset();
        });
        const bgOpRow = mkSpin('Background opacity (%)', '0 % is completely transparent (text stays 100 % crisp).', prefs.int('card-opacity'), 0, 100, 5, v => {
            if (syncing) return;
            prefs.gs.set_int('card-opacity', Math.round(v));
            syncPreset();
        });
        const blurRow = mkSpin('Blur strength (%)', 'Frosted Glass only. 0 % uses pure live transparency with no blur.', prefs.int('blur-strength'), 0, 100, 5, v => {
            if (syncing) return;
            prefs.gs.set_int('blur-strength', Math.round(v));
            syncPreset();
        });
        const borderRow = mkSwitch('Show card border & shadow', 'Turn off for frameless floating widgets directly on the wallpaper.', prefs.bool('card-border'), v => {
            if (syncing) return;
            prefs.setBool('card-border', v);
            syncPreset();
        });

        look.add(presetRow);
        look.add(themeRow);
        look.add(bgOpRow);
        look.add(blurRow);
        look.add(borderRow);
        look.add(mkSpin('Content opacity (%)', 'Fades text, graphs and visualizers as well as the card.', prefs.int('opacity'), 20, 100, 5, v => prefs.gs.set_int('opacity', Math.round(v))));
        look.add(mkEntry('Accent colour override', prefs.str('accent-override'), v => prefs.setStr('accent-override', v), 'Empty follows the GNOME accent colour. Use a CSS colour such as #3584e4.'));
        look.add(mkSpin('Global scale (%)', undefined, prefs.int('scale'), 75, 200, 5, v => prefs.gs.set_int('scale', Math.round(v))));
        page.add(look);

        const units = mkGroup(_('Units'));
        units.add(mkChoiceRow('Temperature', undefined, [['c', '°C'], ['f', '°F']], prefs.str('temperature-unit'), v => prefs.setStr('temperature-unit', v)));
        units.add(mkChoiceRow('Network speed', undefined, [['bytes', 'Bytes per second'], ['bits', 'Bits per second']], prefs.str('network-units'), v => prefs.setStr('network-units', v)));
        page.add(units);

        const poll = mkGroup(_('Polling'), _('How often data is read. Slower polling saves power.'));
        const modeRow = mkChoiceRow('Mode', 'Automatic polls every second and slows down on battery.', [['auto', 'Automatic (battery saver)'], ['normal', 'Normal (1 s)'], ['custom', 'Custom']], prefs.str('poll-mode'), v => prefs.setStr('poll-mode', v));
        poll.add(modeRow);
        poll.add(mkSpin('Custom interval (ms)', undefined, prefs.int('poll-custom-ms'), 250, 60000, 250, v => prefs.gs.set_int('poll-custom-ms', Math.round(v))));
        poll.add(mkSwitch('Pause while locked', 'When off, data keeps updating on the lock screen (it is not shown there).', prefs.bool('pause-while-locked'), v => prefs.setBool('pause-while-locked', v)));
        page.add(poll);

        const io = mkGroup(_('Settings backup'));
        io.add(actionRow('Export settings', 'Save all settings and the widget layout to a JSON file.', 'Export…', b => void this.exportSettings(prefs, b)));
        io.add(actionRow('Import settings', 'Load a file saved with Export.', 'Import…', b => void this.importSettings(prefs, b)));
        page.add(io);
        return page;
    }

    private async exportSettings(prefs: Prefs, from: Gtk.Widget): Promise<void> {
        const dlg = new Gtk.FileDialog({title: _('Export Deskpulse settings'), initial_name: 'deskpulse-settings.json'});
        try {
            const file = await new Promise<Gio.File>((res, rej) => dlg.save(from.get_root() as Gtk.Window, null, (d, r) => {
                try {
                    res((d as Gtk.FileDialog).save_finish(r));
                } catch (e) {
                    rej(e);
                }
            }));
            const out: Record<string, unknown> = {};
            for (const k of prefs.gs.settings_schema?.list_keys() ?? []) {
                if (k === 'focus-widget' || k === 'edit-mode') continue;
                out[k] = prefs.gs.get_value(k).recursiveUnpack();
            }
            file.replace_contents(new TextEncoder().encode(JSON.stringify({deskpulse: 1, settings: out}, null, 2)), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch {
            // cancelled
        }
    }

    private async importSettings(prefs: Prefs, from: Gtk.Widget): Promise<void> {
        const dlg = new Gtk.FileDialog({title: _('Import Deskpulse settings')});
        try {
            const file = await new Promise<Gio.File>((res, rej) => dlg.open(from.get_root() as Gtk.Window, null, (d, r) => {
                try {
                    res((d as Gtk.FileDialog).open_finish(r));
                } catch (e) {
                    rej(e);
                }
            }));
            const [ok, bytes] = file.load_contents(null);
            if (!ok) return;
            const data = JSON.parse(new TextDecoder().decode(bytes)) as {settings?: Record<string, unknown>};
            for (const [k, v] of Object.entries(data.settings ?? {})) {
                if (!prefs.gs.settings_schema?.has_key(k) || k === 'focus-widget' || k === 'edit-mode') continue;
                const schemaKey = prefs.gs.settings_schema.get_key(k);
                const type = schemaKey.get_value_type().dup_string();
                try {
                    const variant = new GLib.Variant(type, v as never);
                    if (schemaKey.range_check(variant)) prefs.gs.set_value(k, variant);
                } catch {
                    // skip values that no longer fit the schema
                }
            }
        } catch {
            // cancelled or invalid file
        }
    }

    private layoutPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('layout', 'Layout', 'view-grid-symbolic');
        const g = mkGroup(_('Arranging widgets'));
        g.add(actionRow('Edit layout', 'Drag, resize, rotate visualizers, add and remove widgets right on the desktop.', 'Start editing', () => prefs.setBool('edit-mode', true)));
        g.add(mkEntry('Edit-mode shortcut', prefs.gs.get_strv('edit-shortcut')[0] ?? '', v => prefs.gs.set_strv('edit-shortcut', v ? [v] : []), 'For example <Super><Alt>w'));
        g.add(mkSpin('Snap grid (px)', undefined, prefs.int('grid-size'), 4, 32, 2, v => prefs.gs.set_int('grid-size', Math.round(v))));
        g.add(mkChoiceRow('Click on a locked widget', '“Click-through” lets desktop clicks pass straight through widgets.', [['none', 'Click-through (non-clickable)'], ['expand', 'Expands extra details']], prefs.str('click-action'), v => prefs.setStr('click-action', v)));
        page.add(g);
        const r = mkGroup(_('Reset'));
        r.add(actionRow('Reset layout', 'Remove all widgets from this monitor setup and place the default set again.', 'Reset', () => {
            const f = prefs.readLayout();
            if (f.last) delete f.setups[f.last];
            prefs.writeLayout(f);
        }));
        page.add(r);
        return page;
    }

    private widgetPage(type: WidgetType, editor: LayoutEditor, focusId: string): Adw.PreferencesPage {
        const page = this.page(`widget-${type}`, TYPE_TITLES[type], TYPE_ICONS[type]);
        const recs = editor.records().filter(r => r.type === type);
        const group = mkGroup(
            _(TYPE_TITLES[type]),
            recs.length ? _('Each widget of this kind has its own settings.') : _('There is no widget of this kind on the desktop. Start editing the layout to add one.'),
        );
        recs.forEach((rec, i) => {
            const exp = plain(
                new Adw.ExpanderRow({expanded: rec.id === focusId || recs.length === 1}),
                `${_(TYPE_TITLES[type])} ${recs.length > 1 ? i + 1 : ''}`.trim(),
                rec.id,
            );
            if (type === 'visualizer') this.addVisualizerControls(exp, rec, editor);
            for (const spec of [...OPTIONS[type], ...COMMON]) {
                const cur = rec.opts[spec.key] ?? spec.def;
                switch (spec.kind) {
                case 'bool':
                    exp.add_row(mkSwitch(spec.label, spec.subtitle, !!cur, v => editor.setOpt(rec.id, spec.key, v)));
                    break;
                case 'tri-bool': {
                    const curStr = rec.opts[spec.key] === true ? 'on' : rec.opts[spec.key] === false ? 'off' : 'auto';
                    exp.add_row(mkChoiceRow(spec.label, spec.subtitle, [['auto', 'Follow global'], ['on', 'Always show'], ['off', 'Borderless']], curStr, v => {
                        editor.setOpt(rec.id, spec.key, v === 'on' ? true : v === 'off' ? false : undefined);
                    }));
                    break;
                }
                case 'number':
                    exp.add_row(mkSpin(spec.label, spec.subtitle, Number(cur), spec.min ?? 0, spec.max ?? 100, spec.step ?? 1, v => editor.setOpt(rec.id, spec.key, v)));
                    break;
                case 'text':
                    exp.add_row(mkEntry(spec.label, String(cur), v => editor.setOpt(rec.id, spec.key, v), spec.subtitle));
                    break;
                case 'choice':
                    exp.add_row(mkChoiceRow(spec.label, spec.subtitle, spec.choices ?? [], String(cur), v => editor.setOpt(rec.id, spec.key, typeof spec.def === 'number' ? Number(v) : v)));
                    break;
                }
            }
            group.add(exp);
        });
        page.add(group);
        return page;
    }

    /** Design + dynamically filtered Variant + friendly Orientation preset + fine Rotation angle. */
    private addVisualizerControls(exp: Adw.ExpanderRow, rec: WidgetRecord, editor: LayoutEditor): void {
        let curDesign = String(rec.opts['design'] ?? 'pillars');
        if (!VARIANTS_BY_DESIGN[curDesign]) curDesign = 'pillars';
        let curVariants = VARIANTS_BY_DESIGN[curDesign] as Choice[];
        let updatingVariant = false;

        const variantRow = plain(new Adw.ComboRow({model: Gtk.StringList.new(curVariants.map(c => _(c[1])))}), _('Variant'));
        const setVariantModel = (design: string, selectedKey: string) => {
            updatingVariant = true;
            curVariants = VARIANTS_BY_DESIGN[design] ?? (VARIANTS_BY_DESIGN['pillars'] as Choice[]);
            variantRow.model = Gtk.StringList.new(curVariants.map(c => _(c[1])));
            variantRow.selected = Math.max(0, curVariants.findIndex(c => c[0] === selectedKey));
            updatingVariant = false;
        };
        setVariantModel(curDesign, String(rec.opts['variant'] ?? DESIGN_VARIANTS[curDesign] ?? 'rise'));
        variantRow.connect('notify::selected', () => {
            if (updatingVariant) return;
            const it = curVariants[variantRow.selected];
            if (it) editor.setOpt(rec.id, 'variant', it[0]);
        });

        const designRow = mkChoiceRow('Design', 'Pillars/Silk/Halo/Aurora show frequencies; Oscilloscope & Soundwave show waveforms.', VIZ_DESIGNS, curDesign, v => {
            curDesign = v;
            const defVar = DESIGN_VARIANTS[v] ?? 'rise';
            editor.setOpt(rec.id, 'design', v);
            setVariantModel(v, defVar);
        });
        exp.add_row(designRow);
        exp.add_row(variantRow);

        // Rotation: friendly Orientation preset linked to fine 0°–355° angle spin control.
        const initialDeg = normalizeAngle(typeof rec.opts['rotation'] === 'number' ? rec.opts['rotation'] : 0);
        const presetOf = (deg: number) => (deg === 0 || deg === 90 || deg === 180 || deg === 270 ? String(deg) : 'custom');
        let syncingRot = false;

        const angleRow = mkSpin('Rotation angle (°)', 'Fine angle for any orientation (0–355°). 90°/270° auto-swaps card width & height.', initialDeg, 0, 355, 5, v => {
            if (syncingRot) return;
            const deg = normalizeAngle(v);
            syncingRot = true;
            const p = presetOf(deg);
            orientRow.selected = Math.max(0, ORIENTATION_PRESETS.findIndex(c => c[0] === p));
            syncingRot = false;
            editor.setOpt(rec.id, 'rotation', deg);
        });

        const orientRow = mkChoiceRow('Orientation', 'Flip upside down (180°) or dock vertically along a screen edge (90° / 270°).', ORIENTATION_PRESETS, presetOf(initialDeg), v => {
            if (syncingRot || v === 'custom') return;
            const deg = Number(v);
            syncingRot = true;
            angleRow.value = deg;
            syncingRot = false;
            editor.setOpt(rec.id, 'rotation', deg);
        });

        exp.add_row(orientRow);
        exp.add_row(angleRow);
    }

    private audioPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('audio', 'Audio', 'audio-speakers-symbolic');
        const g = mkGroup(_('Sound visualizer defaults'), _('Used by new visualizers; each widget can override them.'));
        g.add(mkChoiceRow('Default design', undefined, VIZ_DESIGNS, prefs.str('audio-default-style'), v => prefs.setStr('audio-default-style', v)));
        g.add(mkSpin('Sensitivity (0 = automatic)', undefined, prefs.dbl('audio-sensitivity'), 0, 8, 0.1, v => prefs.gs.set_double('audio-sensitivity', v)));
        g.add(mkChoiceRow('Frame-rate cap', 'At most 30 fps on battery. Higher frame rates use more GNOME Shell CPU.', [['15', '15 fps (lightest)'], ['30', '30 fps'], ['60', '60 fps (heaviest)']], String(prefs.int('audio-fps')), v => prefs.gs.set_int('audio-fps', Number(v))));
        const sourceRow = plain(new Adw.ComboRow(), _('Audio source'), _('Output devices are monitored while they play; inputs use the microphone.'));
        const sources: Choice[] = [['default', _('Default output')]];
        const savedSource = prefs.str('audio-source');
        let syncingSource = false;
        sourceRow.model = Gtk.StringList.new([_('Default output')]);
        void daemonCall('ListAudioDevices', null, '(aa{sv})', 15000, this._cancel).then(r => {
            if (this._closed) return;
            for (const d of r.get_child_value(0).recursiveUnpack() as Array<Record<string, unknown>>) {
                const label = String(d['description'] ?? d['name']);
                sources.push([d['kind'] === 'sink' ? `sink:${d['name']}` : `input:${d['name']}`, `${d['kind'] === 'sink' ? '' : '🎤 '}${label}`]);
            }
            if (savedSource && !sources.some(s => s[0] === savedSource)) {
                sources.push([savedSource, savedSource]);
            }
            syncingSource = true;
            sourceRow.model = Gtk.StringList.new(sources.map(s => s[1]));
            sourceRow.selected = Math.max(0, sources.findIndex(s => s[0] === savedSource));
            syncingSource = false;
        }).catch(() => undefined);
        sourceRow.connect('notify::selected', () => {
            if (syncingSource) return;
            const s = sources[sourceRow.selected];
            if (s) prefs.setStr('audio-source', s[0]);
        });
        g.add(sourceRow);
        page.add(g);
        const m = mkGroup(_('Now playing'));
        m.add(mkSwitch('Show now playing', 'Title, artist, album and playback progress from media players.', prefs.bool('media-enabled'), v => prefs.setBool('media-enabled', v)));
        m.add(mkSwitch('Download album art from the internet', 'When a player gives an https address for the cover, fetch and cache it. Local covers always work.', prefs.bool('fetch-remote-art'), v => prefs.setBool('fetch-remote-art', v)));
        page.add(m);
        return page;
    }

    private networkPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('network', 'Network', 'network-wireless-symbolic');
        const g = mkGroup(_('Connection'));
        const ifaces: Choice[] = [['auto', 'Automatic (default route)']];
        try {
            const dir = Gio.File.new_for_path('/sys/class/net');
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info: Gio.FileInfo | null;
            while ((info = en.next_file(null)) !== null) {
                const n = info.get_name();
                if (n !== 'lo') ifaces.push([n, n]);
            }
        } catch {
            // sysfs not readable
        }
        const savedIface = prefs.str('net-interface');
        if (savedIface && !ifaces.some(i => i[0] === savedIface)) ifaces.push([savedIface, savedIface]);
        g.add(mkChoiceRow('Interface', undefined, ifaces, savedIface, v => prefs.setStr('net-interface', v)));
        g.add(mkEntry('Latency host', prefs.str('ping-host'), v => prefs.setStr('ping-host', v), 'Host or address probed for latency'));
        page.add(g);
        const ip = mkGroup(_('Public IP address'), _('Off by default. When on, the lookup service learns your public address.'));
        ip.add(mkSwitch('Look up public IP', undefined, prefs.bool('public-ip'), v => prefs.setBool('public-ip', v)));
        ip.add(mkEntry('Lookup service (https)', prefs.str('public-ip-url'), v => prefs.setStr('public-ip-url', v)));
        page.add(ip);
        const u = mkGroup(_('Data usage'));
        u.add(mkSwitch('Keep daily and monthly totals', 'Stored in ~/.local/state/deskpulse/', prefs.bool('usage-enabled'), v => prefs.setBool('usage-enabled', v)));
        u.add(mkSpin('Monthly cycle starts on day', undefined, prefs.int('usage-cycle-day'), 1, 28, 1, v => prefs.gs.set_int('usage-cycle-day', Math.round(v))));
        let armed = 0;
        u.add(actionRow('Reset data usage', 'Erase all stored totals. This cannot be undone.', 'Reset', b => {
            if (!armed) {
                b.label = _('Click again to erase');
                armed = this.addTimer(GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
                    this._timers.delete(armed);
                    armed = 0;
                    b.label = _('Reset');
                    return GLib.SOURCE_REMOVE;
                }));
                return;
            }
            this.clearTimer(armed);
            armed = 0;
            void daemonCall('ResetUsage', new GLib.Variant('(s)', ['usage']), '()', 15000, this._cancel)
                .then(() => {
                    if (!this._closed) b.label = _('Done');
                })
                .catch(() => {
                    if (!this._closed) b.label = _('Daemon not running');
                });
        }));
        page.add(u);
        return page;
    }

    private alertsPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('alerts', 'Alerts', 'preferences-system-notifications-symbolic');
        const g = mkGroup(_('Notifications'));
        g.add(mkSwitch('Show alert notifications', 'The same limits colour the widgets yellow and red.', prefs.bool('alerts-enabled'), v => prefs.setBool('alerts-enabled', v)));
        page.add(g);
        let rules: Record<string, Record<string, number | boolean>> = {};
        try {
            rules = prefs.str('alert-rules-json') ? JSON.parse(prefs.str('alert-rules-json')) as typeof rules : {};
        } catch {
            rules = {};
        }
        const save = () => prefs.setStr('alert-rules-json', JSON.stringify(rules));
        const rg = mkGroup(_('Rules'), _('Each rule fires once when its value stays above the limit for the duration, then waits for the cooldown. Limit 0 means: the sensor’s own limit minus 10 °C (90 °C if none).'));
        for (const r of ALERT_RULES) {
            const def = ALERT_DEFAULTS[r.key] ?? {threshold: 0, duration_s: 10, hysteresis: 5, cooldown_s: 300};
            const cur = {...def, enabled: true, ...(rules[r.key] ?? {})} as Record<string, number | boolean>;
            const exp = plain(new Adw.ExpanderRow({show_enable_switch: true, enable_expansion: !!cur['enabled']}), _(r.label));
            exp.connect('notify::enable-expansion', () => {
                rules[r.key] = {...cur, ...(rules[r.key] ?? {}), enabled: exp.enable_expansion};
                save();
            });
            const set = (k: string) => (v: number) => {
                rules[r.key] = {...cur, ...(rules[r.key] ?? {}), [k]: v};
                save();
            };
            if (r.hasThreshold) exp.add_row(mkSpin(`Limit (${r.unit})`, undefined, Number(cur['threshold']), 0, 130, 1, set('threshold')));
            exp.add_row(mkSpin('Duration above the limit (s)', undefined, Number(cur['duration_s']), 0, 3600, 5, set('duration_s')));
            if (r.hasThreshold) exp.add_row(mkSpin('Hysteresis', 'Must fall this far below the limit before the rule re-arms', Number(cur['hysteresis']), 0, 50, 1, set('hysteresis')));
            exp.add_row(mkSpin('Cooldown (s)', undefined, Number(cur['cooldown_s']), 0, 86400, 30, set('cooldown_s')));
            rg.add(exp);
        }
        page.add(rg);
        return page;
    }

    private privacyPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('privacy', 'Privacy', 'security-high-symbolic');
        const g = mkGroup(
            _('Privacy'),
            _('Deskpulse sends no telemetry. The only network requests are the optional public-IP lookup and album-art addresses given by your media player; both can be switched off.'),
        );
        g.add(mkSwitch('Privacy mode', 'Hides serial numbers, MAC addresses, IP addresses and the Wi-Fi name. Handy for screenshots.', prefs.privacy, v => prefs.setBool('privacy-mode', v)));
        page.add(g);
        return page;
    }

    private diagnosticsPage(prefs: Prefs, window: Adw.PreferencesWindow): Adw.PreferencesPage {
        const page = this.page('diagnostics', 'Diagnostics', 'utilities-terminal-symbolic');
        const status = mkGroup(_('Daemon'));
        const statusRow = plain(new Adw.ActionRow(), _('deskpulsed'), _('Checking…'));
        const restart = new Gtk.Button({label: _('Restart'), valign: Gtk.Align.CENTER});
        statusRow.add_suffix(restart);
        status.add(statusRow);
        const refreshStatus = () => {
            daemonCall('GetCapabilities', null, '(a{sv})', 15000, this._cancel)
                .then(() => {
                    if (!this._closed) statusRow.subtitle = _('Running');
                })
                .catch(() => {
                    if (!this._closed) statusRow.subtitle = _('Not running. It starts when the extension asks for data.');
                });
        };
        restart.connect('clicked', () => {
            try {
                const p = Gio.Subprocess.new(['systemctl', '--user', 'restart', 'deskpulsed.service'], Gio.SubprocessFlags.NONE);
                p.wait_async(this._cancel, (_p, res) => {
                    try {
                        p.wait_finish(res);
                    } catch {
                        // reported through the status row
                    }
                    if (this._closed) return;
                    const tid = this.addTimer(GLib.timeout_add(GLib.PRIORITY_DEFAULT, 800, () => {
                        this._timers.delete(tid);
                        if (!this._closed) refreshStatus();
                        return GLib.SOURCE_REMOVE;
                    }));
                });
            } catch (e) {
                statusRow.subtitle = e instanceof Error ? e.message : String(e);
            }
        });
        refreshStatus();
        page.add(status);

        const optional = mkGroup(_('Optional features that need your password'));
        const msg = plain(new Adw.ActionRow(), _('Result'), _('Nothing requested yet'));
        const caps = mkGroup(_('What was detected'), _('Features that are not available show the reason and how to fix it.'));
        const capRows: Adw.ActionRow[] = [];
        const loadCaps = () => {
            if (this._closed) return;
            for (const r of capRows) caps.remove(r);
            capRows.length = 0;
            daemonCall('GetCapabilities', null, '(a{sv})', 15000, this._cancel).then(r => {
                if (this._closed) return;
                const d = r.get_child_value(0).recursiveUnpack() as Record<string, string>;
                const list = Object.values(d).map(v => JSON.parse(v) as {label: string; available: boolean; reason?: string; hint?: string}).sort((a, b) => Number(a.available) - Number(b.available) || a.label.localeCompare(b.label));
                for (const c of list) {
                    const row = plain(new Adw.ActionRow(), c.label, c.available ? _('Available') : `${c.reason ?? ''}${c.hint ? `\n${c.hint}` : ''}`);
                    row.add_prefix(new Gtk.Image({icon_name: c.available ? 'emblem-ok-symbolic' : 'dialog-warning-symbolic'}));
                    caps.add(row);
                    capRows.push(row);
                }
            }).catch(() => {
                if (this._closed) return;
                const row = plain(new Adw.ActionRow(), _('The daemon is not running'), _('Capabilities appear once deskpulsed is started.'));
                caps.add(row);
                capRows.push(row);
            });
        };
        const run = (action: string) => () => {
            msg.subtitle = _('Waiting for authentication…');
            // Allow 2 minutes so users have plenty of time for the pkexec password prompt.
            void daemonCall('RunPrivilegedSetup', new GLib.Variant('(s)', [action]), '(s)', 120_000, this._cancel)
                .then(r => {
                    if (this._closed) return;
                    const parsed = JSON.parse(r.get_child_value(0).get_string()[0]) as {ok?: boolean; message?: string};
                    msg.subtitle = String(parsed.message ?? '');
                    if (parsed.ok) loadCaps();
                })
                .catch(e => {
                    if (!this._closed) msg.subtitle = e instanceof Error ? e.message : String(e);
                });
        };
        optional.add(actionRow('Enable CPU power readings', 'Reading the energy counter is limited to root as a protection against the Platypus side-channel attack. This installs a udev rule that lets the “deskpulse” group read it and adds you to that group (log out and in afterwards).', 'Enable…', run('enable-power-readings')));
        optional.add(actionRow('Disable CPU power readings', 'Removes the udev rule and your group membership.', 'Disable…', run('disable-power-readings')));
        optional.add(actionRow('Read memory details', 'Runs dmidecode once (asks for your password) when this machine does not expose memory module details to normal users.', 'Read…', run('read-memory-details')));
        optional.add(msg);
        page.add(optional);

        loadCaps();
        const reload = new Gtk.Button({label: _('Refresh'), valign: Gtk.Align.CENTER});
        reload.connect('clicked', loadCaps);
        caps.set_header_suffix(reload);
        page.add(caps);

        const dbg = mkGroup(_('Support'));
        dbg.add(actionRow('Copy debug info', 'Copies the capability report and versions for a bug report.', 'Copy', b => {
            void daemonCall('GetCapabilities', null, '(a{sv})', 15000, this._cancel).then(r => {
                if (this._closed) return;
                const caps2 = r.get_child_value(0).recursiveUnpack() as Record<string, string>;
                const text = JSON.stringify({deskpulse: this.metadata['version-name'], gnome: this.metadata['shell-version'], capabilities: Object.values(caps2).map(v => JSON.parse(v) as unknown)}, null, 2);
                Gdk.Display.get_default()?.get_clipboard().set(text);
                b.label = _('Copied');
            }).catch(() => {
                if (!this._closed) b.label = _('Daemon not running');
            });
        }));
        page.add(dbg);
        void window;
        void prefs;
        return page;
    }

    private aboutPage(): Adw.PreferencesPage {
        const page = this.page('about', 'About', 'help-about-symbolic');
        const g = mkGroup();
        g.add(plain(new Adw.ActionRow(), _('Deskpulse'), `${_('Version')} ${String(this.metadata['version-name'] ?? '')}`));
        g.add(plain(new Adw.ActionRow(), _('Author'), 'Ali Kenjo'));
        g.add(plain(new Adw.ActionRow(), _('License'), 'GPL-3.0-or-later'));
        const link = plain(new Adw.ActionRow({activatable: true}), _('Source code and bug reports'), 'https://github.com/ali-kenjo/deskpulse');
        link.connect('activated', () => Gtk.show_uri(null, 'https://github.com/ali-kenjo/deskpulse', Gdk.CURRENT_TIME));
        g.add(link);
        page.add(g);
        return page;
    }
}
