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

type Choice = [string, string];

const GRAPH_MINUTES: Choice[] = [['1', '1 minute'], ['5', '5 minutes'], ['15', '15 minutes'], ['60', '60 minutes']];

interface OptSpec {
    key: string;
    label: string;
    kind: 'bool' | 'choice' | 'number' | 'text';
    def: unknown;
    choices?: Choice[];
    min?: number;
    max?: number;
    step?: number;
    subtitle?: string;
}

const COMMON: OptSpec[] = [
    {key: 'opacity', label: 'Opacity of this widget (%)', kind: 'number', def: 100, min: 20, max: 100, step: 5},
];

function graphOpt(): OptSpec {
    return {key: 'graph-minutes', label: 'Graph covers', kind: 'choice', def: 5, choices: GRAPH_MINUTES};
}

const OPTIONS: Record<WidgetType, OptSpec[]> = {
    cpu: [
        {key: 'show-temp', label: 'Show temperature', kind: 'bool', def: true},
        {key: 'show-clock', label: 'Show clock speed', kind: 'bool', def: true},
        {key: 'show-graph', label: 'Show history graph', kind: 'bool', def: true},
        graphOpt(),
        {key: 'warn-cpu_temp', label: 'Temperature warning (°C, 0 = automatic)', kind: 'number', def: 0, min: 0, max: 130, step: 1},
        {key: 'crit-cpu_temp', label: 'Temperature critical (°C, 0 = automatic)', kind: 'number', def: 0, min: 0, max: 130, step: 1},
        {key: 'warn-cpu_high', label: 'Usage warning (%)', kind: 'number', def: 0, min: 0, max: 100, step: 1, subtitle: '0 = default (80)'},
        {key: 'crit-cpu_high', label: 'Usage critical (%)', kind: 'number', def: 0, min: 0, max: 100, step: 1, subtitle: '0 = default (95)'},
    ],
    ram: [
        {key: 'show-swap', label: 'Show swap', kind: 'bool', def: true},
        {key: 'show-graph', label: 'Show history graph', kind: 'bool', def: true},
        graphOpt(),
        {key: 'warn-ram_pct', label: 'Usage warning (%)', kind: 'number', def: 0, min: 0, max: 100, step: 1, subtitle: '0 = default (80)'},
        {key: 'crit-ram_pct', label: 'Usage critical (%)', kind: 'number', def: 0, min: 0, max: 100, step: 1, subtitle: '0 = default (92)'},
    ],
    gpu: [
        {key: 'show-temp', label: 'Show temperature', kind: 'bool', def: true},
        {key: 'show-clock', label: 'Show clock speed', kind: 'bool', def: true},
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
        {key: 'week-number', label: 'Show ISO week number', kind: 'bool', def: false},
        {key: 'second-hand', label: 'Analog second hand', kind: 'bool', def: true},
        {key: 'smooth-seconds', label: 'Smooth second hand (otherwise it ticks)', kind: 'bool', def: false},
        {key: 'world-clocks', label: 'World clocks', kind: 'text', def: '', subtitle: 'Empty uses the cities from GNOME Clocks. Or list Name=Zone, e.g. Tokyo=Asia/Tokyo, New York=America/New_York'},
    ],
    visualizer: [
        {key: 'design', label: 'Design', kind: 'choice', def: 'pillars', choices: [['pillars', 'Pillars'], ['silk', 'Silk'], ['halo', 'Halo'], ['aurora', 'Aurora']]},
        {key: 'variant', label: 'Variant', kind: 'choice', def: 'rise', subtitle: 'Pillars: rise, mirror, led. Silk: single, stereo. Halo: spokes, ring. Aurora: card, edge', choices: [
            ['rise', 'Pillars: Rise'], ['mirror', 'Pillars: Mirror'], ['led', 'Pillars: LED'], ['single', 'Silk: Single'], ['stereo', 'Silk: Stereo Lens'],
            ['spokes', 'Halo: Spokes'], ['ring', 'Halo: Ring'], ['card', 'Aurora: Card'], ['edge', 'Aurora: Edge strip'],
        ]},
        {key: 'color-mode', label: 'Colours', kind: 'choice', def: 'accent', choices: [['accent', 'Accent'], ['spectrum', 'Spectrum'], ['album', 'Album art']]},
        {key: 'source', label: 'Audio source', kind: 'text', def: '', subtitle: 'default, sink:NODE_NAME or input:NODE_NAME; empty uses the audio default'},
        {key: 'sensitivity', label: 'Sensitivity (0 = automatic)', kind: 'number', def: 0, min: 0, max: 8, step: 0.1},
        {key: 'smooth', label: 'Snappy ↔ Smooth (0.6 – 1.6)', kind: 'number', def: 1, min: 0.6, max: 1.6, step: 0.1},
        {key: 'fmin', label: 'Lowest frequency (Hz)', kind: 'number', def: 30, min: 20, max: 2000, step: 10},
        {key: 'fmax', label: 'Highest frequency (Hz)', kind: 'number', def: 16000, min: 500, max: 20000, step: 100},
        {key: 'fps', label: 'Frame-rate cap', kind: 'choice', def: 30, choices: [['15', '15 fps (lightest)'], ['30', '30 fps'], ['60', '60 fps (heaviest)']]},
        {key: 'now-playing', label: 'Show now playing in the expanded view', kind: 'bool', def: true},
        {key: 'edge', label: 'Aurora edge strip position', kind: 'choice', def: 'bottom', choices: [['bottom', 'Bottom edge'], ['top', 'Top edge']]},
    ],
    network: [
        {key: 'show-graph', label: 'Show history graph', kind: 'bool', def: true},
        graphOpt(),
    ],
};

/** The variant a design starts with when none was chosen. */
const DESIGN_VARIANTS: Record<string, string> = {pillars: 'rise', silk: 'single', halo: 'spokes', aurora: 'card'};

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

function mkChoiceRow(title: string, subtitle: string | undefined, items: Choice[], current: string, onChange: (v: string) => void): Adw.ComboRow {
    const row = new Adw.ComboRow({title: _(title), model: Gtk.StringList.new(items.map(i => _(i[1])))});
    if (subtitle) row.subtitle = _(subtitle);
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
    const row = new Adw.SpinRow({
        title: _(title),
        adjustment: new Gtk.Adjustment({lower: min, upper: max, step_increment: step, page_increment: step * 10, value}),
        digits,
    });
    if (subtitle) row.subtitle = _(subtitle);
    row.connect('notify::value', () => onChange(row.value));
    return row;
}

function mkSwitch(title: string, subtitle: string | undefined, active: boolean, onChange: (v: boolean) => void): Adw.SwitchRow {
    const row = new Adw.SwitchRow({title: _(title), active});
    if (subtitle) row.subtitle = _(subtitle);
    row.connect('notify::active', () => onChange(row.active));
    return row;
}

function mkEntry(title: string, text: string, onChange: (v: string) => void, subtitle?: string): Adw.EntryRow {
    const row = new Adw.EntryRow({title: _(title), text, show_apply_button: true});
    row.connect('apply', () => onChange(row.text));
    if (subtitle) row.tooltip_text = _(subtitle);
    return row;
}

function actionRow(title: string, subtitle: string | undefined, button: string, cb: (b: Gtk.Button) => void): Adw.ActionRow {
    const row = new Adw.ActionRow({title: _(title)});
    if (subtitle) row.subtitle = _(subtitle);
    const b = new Gtk.Button({label: _(button), valign: Gtk.Align.CENTER});
    b.connect('clicked', () => cb(b));
    row.add_suffix(b);
    row.activatable_widget = b;
    return row;
}

/** Plain D-Bus call to the daemon from the settings process. */
function daemonCall(method: string, params: GLib.Variant | null, replyType: string | null): Promise<GLib.Variant> {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(
            BUS_NAME, OBJECT_PATH, INTERFACE_NAME, method, params,
            replyType ? new GLib.VariantType(replyType) : null, Gio.DBusCallFlags.NONE, 15000, null,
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
        rec.opts[key] = value;
        // Structural options come with sensible defaults for the chosen design.
        if (key === 'design') {
            rec.opts['variant'] = DESIGN_VARIANTS[String(value)] ?? 'rise';
            if (value === 'halo') rec.opts['color-mode'] = 'album';
            if (value === 'aurora') delete rec.opts['edge'];
            const dim = ({pillars: [328, 144], silk: [328, 144], halo: [360, 360], aurora: [328, 144]} as Record<string, [number, number]>)[String(value)];
            if (dim) {
                rec.w = dim[0];
                rec.h = dim[1];
            }
        }
        this._prefs.writeLayout(f);
    }
}

// ------------------------------------------------------------------ pages

export default class DeskpulsePreferences extends ExtensionPreferences {
    override async fillPreferencesWindow(window: Adw.PreferencesWindow): Promise<void> {
        const settings = this.getSettings();
        const prefs = new Prefs(settings);
        const editor = new LayoutEditor(prefs);
        window.set_default_size(760, 760);
        window.set_search_enabled(true);

        window.add(this.generalPage(prefs));
        window.add(this.layoutPage(prefs));
        for (const t of WIDGET_TYPES) window.add(this.widgetPage(t, editor));
        window.add(this.audioPage(prefs));
        window.add(this.networkPage(prefs));
        window.add(this.alertsPage(prefs));
        window.add(this.privacyPage(prefs));
        window.add(this.diagnosticsPage(prefs, window));
        window.add(this.aboutPage());

        // Jump to the page of the widget whose gear button opened this window.
        const focus = prefs.str('focus-widget');
        if (focus) {
            const type = focus.split('-')[0] as WidgetType;
            if ((WIDGET_TYPES as readonly string[]).includes(type)) window.set_visible_page_name(`widget-${type}`);
            prefs.setStr('focus-widget', '');
        }
        window.connect('close-request', () => {
            prefs.destroy();
            return false;
        });
    }

    private page(name: string, title: string, icon: string): Adw.PreferencesPage {
        return new Adw.PreferencesPage({name, title: _(title), icon_name: icon});
    }

    private generalPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('general', 'General', 'preferences-system-symbolic');
        const look = new Adw.PreferencesGroup({title: _('Look')});
        look.add(mkChoiceRow('Theme', 'Frosted Glass is see-through over a blurred wallpaper. Native GNOME is solid and quiet.', [['frosted', 'Frosted Glass'], ['native', 'Native GNOME']], prefs.str('theme'), v => prefs.setStr('theme', v)));
        look.add(mkEntry('Accent colour override', prefs.str('accent-override'), v => prefs.setStr('accent-override', v), 'Empty follows the GNOME accent colour. Use a CSS colour such as #3584e4.'));
        look.add(mkSpin('Global scale (%)', undefined, prefs.int('scale'), 75, 200, 5, v => prefs.gs.set_int('scale', Math.round(v))));
        look.add(mkSpin('Opacity (%)', undefined, prefs.int('opacity'), 20, 100, 5, v => prefs.gs.set_int('opacity', Math.round(v))));
        look.add(mkSpin('Blur strength', 'Frosted Glass only', prefs.int('blur-strength'), 0, 100, 5, v => prefs.gs.set_int('blur-strength', Math.round(v))));
        look.add(mkSpin('Card tint (%)', 'Frosted Glass only', prefs.int('card-opacity'), 10, 95, 5, v => prefs.gs.set_int('card-opacity', Math.round(v))));
        page.add(look);

        const units = new Adw.PreferencesGroup({title: _('Units')});
        units.add(mkChoiceRow('Temperature', undefined, [['c', '°C'], ['f', '°F']], prefs.str('temperature-unit'), v => prefs.setStr('temperature-unit', v)));
        units.add(mkChoiceRow('Network speed', undefined, [['bytes', 'Bytes per second'], ['bits', 'Bits per second']], prefs.str('network-units'), v => prefs.setStr('network-units', v)));
        page.add(units);

        const poll = new Adw.PreferencesGroup({title: _('Polling'), description: _('How often data is read. Slower polling saves power.')});
        const modeRow = mkChoiceRow('Mode', 'Automatic polls every second and slows down on battery.', [['auto', 'Automatic (battery saver)'], ['normal', 'Normal (1 s)'], ['custom', 'Custom']], prefs.str('poll-mode'), v => prefs.setStr('poll-mode', v));
        poll.add(modeRow);
        poll.add(mkSpin('Custom interval (ms)', undefined, prefs.int('poll-custom-ms'), 250, 60000, 250, v => prefs.gs.set_int('poll-custom-ms', Math.round(v))));
        poll.add(mkSwitch('Pause while locked', 'When off, data keeps updating on the lock screen (it is not shown there).', prefs.bool('pause-while-locked'), v => prefs.setBool('pause-while-locked', v)));
        page.add(poll);

        const io = new Adw.PreferencesGroup({title: _('Settings backup')});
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
                const type = prefs.gs.settings_schema.get_key(k).get_value_type().dup_string();
                try {
                    prefs.gs.set_value(k, new GLib.Variant(type, v as never));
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
        const g = new Adw.PreferencesGroup({title: _('Arranging widgets')});
        g.add(actionRow('Edit layout', 'Drag, resize, add and remove widgets right on the desktop.', 'Start editing', () => prefs.setBool('edit-mode', true)));
        g.add(mkEntry('Edit-mode shortcut', prefs.gs.get_strv('edit-shortcut')[0] ?? '', v => prefs.gs.set_strv('edit-shortcut', v ? [v] : []), 'For example <Super><Alt>w'));
        g.add(mkSpin('Snap grid (px)', undefined, prefs.int('grid-size'), 4, 32, 2, v => prefs.gs.set_int('grid-size', Math.round(v))));
        g.add(mkChoiceRow('Click on a locked widget', undefined, [['expand', 'Expands its details'], ['none', 'Does nothing']], prefs.str('click-action'), v => prefs.setStr('click-action', v)));
        page.add(g);
        const r = new Adw.PreferencesGroup({title: _('Reset')});
        r.add(actionRow('Reset layout', 'Remove all widgets from this monitor setup and place the default set again.', 'Reset', () => {
            const f = prefs.readLayout();
            if (f.last) delete f.setups[f.last];
            prefs.writeLayout(f);
        }));
        page.add(r);
        return page;
    }

    private widgetPage(type: WidgetType, editor: LayoutEditor): Adw.PreferencesPage {
        const page = this.page(`widget-${type}`, TYPE_TITLES[type], TYPE_ICONS[type]);
        const recs = editor.records().filter(r => r.type === type);
        const group = new Adw.PreferencesGroup({
            title: _(TYPE_TITLES[type]),
            description: recs.length ? _('Each widget of this kind has its own settings.') : _('There is no widget of this kind on the desktop. Start editing the layout to add one.'),
        });
        recs.forEach((rec, i) => {
            const exp = new Adw.ExpanderRow({title: `${_(TYPE_TITLES[type])} ${recs.length > 1 ? i + 1 : ''}`.trim(), subtitle: rec.id});
            for (const spec of [...OPTIONS[type], ...COMMON]) {
                // A visualizer without an explicit variant uses its design's own default, not the first in the list.
                const def = spec.key === 'variant' && type === 'visualizer' ? (DESIGN_VARIANTS[String(rec.opts['design'] ?? 'pillars')] ?? spec.def) : spec.def;
                const cur = rec.opts[spec.key] ?? def;
                switch (spec.kind) {
                case 'bool':
                    exp.add_row(mkSwitch(spec.label, spec.subtitle, !!cur, v => editor.setOpt(rec.id, spec.key, v)));
                    break;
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

    private audioPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('audio', 'Audio', 'audio-speakers-symbolic');
        const g = new Adw.PreferencesGroup({title: _('Sound visualizer defaults'), description: _('Used by new visualizers; each widget can override them.')});
        g.add(mkChoiceRow('Default design', undefined, [['pillars', 'Pillars'], ['silk', 'Silk'], ['halo', 'Halo'], ['aurora', 'Aurora']], prefs.str('audio-default-style'), v => prefs.setStr('audio-default-style', v)));
        g.add(mkSpin('Sensitivity (0 = automatic)', undefined, prefs.dbl('audio-sensitivity'), 0, 8, 0.1, v => prefs.gs.set_double('audio-sensitivity', v)));
        g.add(mkChoiceRow('Frame-rate cap', 'At most 30 fps on battery. Every frame costs CPU in GNOME Shell: about 13 % of one core at 30 fps and 23 % at 60 fps on the author’s laptop.', [['15', '15 fps (lightest)'], ['30', '30 fps'], ['60', '60 fps (heaviest)']], String(prefs.int('audio-fps')), v => prefs.gs.set_int('audio-fps', Number(v))));
        const sourceRow = new Adw.ComboRow({title: _('Audio source'), subtitle: _('Output devices are monitored while they play; inputs use the microphone.')});
        const sources: Choice[] = [['default', 'Default output']];
        sourceRow.model = Gtk.StringList.new([_('Default output')]);
        void daemonCall('ListAudioDevices', null, '(aa{sv})').then(r => {
            for (const d of r.get_child_value(0).recursiveUnpack() as Array<Record<string, unknown>>) {
                const label = String(d['description'] ?? d['name']);
                sources.push([d['kind'] === 'sink' ? `sink:${d['name']}` : `input:${d['name']}`, `${d['kind'] === 'sink' ? '' : '🎤 '}${label}`]);
            }
            sourceRow.model = Gtk.StringList.new(sources.map(s => s[1]));
            sourceRow.selected = Math.max(0, sources.findIndex(s => s[0] === prefs.str('audio-source')));
        }).catch(() => undefined);
        sourceRow.connect('notify::selected', () => {
            const s = sources[sourceRow.selected];
            if (s) prefs.setStr('audio-source', s[0]);
        });
        g.add(sourceRow);
        page.add(g);
        const m = new Adw.PreferencesGroup({title: _('Now playing')});
        m.add(mkSwitch('Show now playing', 'Title, artist, album and controls from media players.', prefs.bool('media-enabled'), v => prefs.setBool('media-enabled', v)));
        m.add(mkSwitch('Download album art from the internet', 'When a player gives an https address for the cover, fetch and cache it. Local covers always work.', prefs.bool('fetch-remote-art'), v => prefs.setBool('fetch-remote-art', v)));
        page.add(m);
        return page;
    }

    private networkPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('network', 'Network', 'network-wireless-symbolic');
        const g = new Adw.PreferencesGroup({title: _('Connection')});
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
        g.add(mkChoiceRow('Interface', undefined, ifaces, prefs.str('net-interface'), v => prefs.setStr('net-interface', v)));
        g.add(mkEntry('Latency host', prefs.str('ping-host'), v => prefs.setStr('ping-host', v), 'Host or address that is pinged in the expanded view'));
        page.add(g);
        const ip = new Adw.PreferencesGroup({title: _('Public IP address'), description: _('Off by default. When on, the lookup service learns your public address.')});
        ip.add(mkSwitch('Look up public IP', undefined, prefs.bool('public-ip'), v => prefs.setBool('public-ip', v)));
        ip.add(mkEntry('Lookup service (https)', prefs.str('public-ip-url'), v => prefs.setStr('public-ip-url', v)));
        page.add(ip);
        const u = new Adw.PreferencesGroup({title: _('Data usage')});
        u.add(mkSwitch('Keep daily and monthly totals', 'Stored in ~/.local/state/deskpulse/', prefs.bool('usage-enabled'), v => prefs.setBool('usage-enabled', v)));
        u.add(mkSpin('Monthly cycle starts on day', undefined, prefs.int('usage-cycle-day'), 1, 28, 1, v => prefs.gs.set_int('usage-cycle-day', Math.round(v))));
        // Erasing is permanent: the first click only asks, the second one erases (as in the Network widget).
        let armed = 0;
        u.add(actionRow('Reset data usage', 'Erase all stored totals. This cannot be undone.', 'Reset', b => {
            if (!armed) {
                b.label = _('Click again to erase');
                armed = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
                    armed = 0;
                    b.label = _('Reset');
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            GLib.source_remove(armed);
            armed = 0;
            void daemonCall('ResetUsage', new GLib.Variant('(s)', ['usage']), '()').then(() => (b.label = _('Done'))).catch(() => (b.label = _('Daemon not running')));
        }));
        page.add(u);
        return page;
    }

    private alertsPage(prefs: Prefs): Adw.PreferencesPage {
        const page = this.page('alerts', 'Alerts', 'preferences-system-notifications-symbolic');
        const g = new Adw.PreferencesGroup({title: _('Notifications')});
        g.add(mkSwitch('Show alert notifications', 'The same limits colour the widgets yellow and red.', prefs.bool('alerts-enabled'), v => prefs.setBool('alerts-enabled', v)));
        page.add(g);
        let rules: Record<string, Record<string, number | boolean>> = {};
        try {
            rules = prefs.str('alert-rules-json') ? JSON.parse(prefs.str('alert-rules-json')) as typeof rules : {};
        } catch {
            rules = {};
        }
        const save = () => prefs.setStr('alert-rules-json', JSON.stringify(rules));
        const rg = new Adw.PreferencesGroup({title: _('Rules'), description: _('Each rule fires once when its value stays above the limit for the duration, then waits for the cooldown. Limit 0 means: the sensor’s own limit minus 10 °C (90 °C if none).')});
        for (const r of ALERT_RULES) {
            const def = ALERT_DEFAULTS[r.key] ?? {threshold: 0, duration_s: 10, hysteresis: 5, cooldown_s: 300};
            const cur = {...def, enabled: true, ...(rules[r.key] ?? {})} as Record<string, number | boolean>;
            const exp = new Adw.ExpanderRow({title: _(r.label), show_enable_switch: true, enable_expansion: !!cur['enabled']});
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
        const g = new Adw.PreferencesGroup({
            title: _('Privacy'),
            description: _('Deskpulse sends no telemetry. The only network requests are the optional public-IP lookup and album-art addresses given by your media player; both can be switched off.'),
        });
        g.add(mkSwitch('Privacy mode', 'Hides serial numbers, MAC addresses, IP addresses and the Wi-Fi name. Handy for screenshots.', prefs.privacy, v => prefs.setBool('privacy-mode', v)));
        page.add(g);
        return page;
    }

    private diagnosticsPage(prefs: Prefs, window: Adw.PreferencesWindow): Adw.PreferencesPage {
        const page = this.page('diagnostics', 'Diagnostics', 'utilities-terminal-symbolic');
        const status = new Adw.PreferencesGroup({title: _('Daemon')});
        const statusRow = new Adw.ActionRow({title: _('deskpulsed'), subtitle: _('Checking…')});
        const restart = new Gtk.Button({label: _('Restart'), valign: Gtk.Align.CENTER});
        statusRow.add_suffix(restart);
        status.add(statusRow);
        const refreshStatus = () => {
            daemonCall('GetCapabilities', null, '(a{sv})').then(() => (statusRow.subtitle = _('Running'))).catch(() => (statusRow.subtitle = _('Not running. It starts when the extension asks for data.')));
        };
        restart.connect('clicked', () => {
            try {
                const p = Gio.Subprocess.new(['systemctl', '--user', 'restart', 'deskpulsed.service'], Gio.SubprocessFlags.NONE);
                p.wait_async(null, (_p, res) => {
                    try {
                        p.wait_finish(res);
                    } catch {
                        // reported through the status row
                    }
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 800, () => {
                        refreshStatus();
                        return GLib.SOURCE_REMOVE;
                    });
                });
            } catch (e) {
                statusRow.subtitle = e instanceof Error ? e.message : String(e);
            }
        });
        refreshStatus();
        page.add(status);

        const optional = new Adw.PreferencesGroup({title: _('Optional features that need your password')});
        const msg = new Adw.ActionRow({title: _('Result'), subtitle: _('Nothing requested yet')});
        const run = (action: string) => () => {
            msg.subtitle = _('Waiting for authentication…');
            void daemonCall('RunPrivilegedSetup', new GLib.Variant('(s)', [action]), '(s)')
                .then(r => (msg.subtitle = String((JSON.parse(r.get_child_value(0).get_string()[0]) as {message?: string}).message ?? '')))
                .catch(e => (msg.subtitle = e instanceof Error ? e.message : String(e)));
        };
        optional.add(actionRow('Enable CPU power readings', 'Reading the energy counter is limited to root as a protection against the Platypus side-channel attack. This installs a udev rule that lets the “deskpulse” group read it and adds you to that group (log out and in afterwards).', 'Enable…', run('enable-power-readings')));
        optional.add(actionRow('Disable CPU power readings', 'Removes the udev rule and your group membership.', 'Disable…', run('disable-power-readings')));
        optional.add(actionRow('Read memory details', 'Runs dmidecode once (asks for your password) when this machine does not expose memory module details to normal users.', 'Read…', run('read-memory-details')));
        optional.add(msg);
        page.add(optional);

        const caps = new Adw.PreferencesGroup({title: _('What was detected'), description: _('Features that are not available show the reason and how to fix it.')});
        const capRows: Adw.ActionRow[] = [];
        const loadCaps = () => {
            for (const r of capRows) caps.remove(r);
            capRows.length = 0;
            daemonCall('GetCapabilities', null, '(a{sv})').then(r => {
                const d = r.get_child_value(0).recursiveUnpack() as Record<string, string>;
                const list = Object.values(d).map(v => JSON.parse(v) as {label: string; available: boolean; reason?: string; hint?: string}).sort((a, b) => Number(a.available) - Number(b.available) || a.label.localeCompare(b.label));
                for (const c of list) {
                    const row = new Adw.ActionRow({title: c.label, subtitle: c.available ? _('Available') : `${c.reason ?? ''}${c.hint ? `\n${c.hint}` : ''}`});
                    row.add_prefix(new Gtk.Image({icon_name: c.available ? 'emblem-ok-symbolic' : 'dialog-warning-symbolic'}));
                    caps.add(row);
                    capRows.push(row);
                }
            }).catch(() => {
                const row = new Adw.ActionRow({title: _('The daemon is not running'), subtitle: _('Capabilities appear once deskpulsed is started.')});
                caps.add(row);
                capRows.push(row);
            });
        };
        loadCaps();
        const reload = new Gtk.Button({label: _('Refresh'), valign: Gtk.Align.CENTER});
        reload.connect('clicked', loadCaps);
        caps.set_header_suffix(reload);
        page.add(caps);

        const dbg = new Adw.PreferencesGroup({title: _('Support')});
        dbg.add(actionRow('Copy debug info', 'Copies the capability report and versions for a bug report.', 'Copy', b => {
            void daemonCall('GetCapabilities', null, '(a{sv})').then(r => {
                const caps2 = r.get_child_value(0).recursiveUnpack() as Record<string, string>;
                const text = JSON.stringify({deskpulse: this.metadata['version-name'], gnome: this.metadata['shell-version'], capabilities: Object.values(caps2).map(v => JSON.parse(v) as unknown)}, null, 2);
                Gdk.Display.get_default()?.get_clipboard().set(text);
                b.label = _('Copied');
            }).catch(() => (b.label = _('Daemon not running')));
        }));
        page.add(dbg);
        void window;
        void prefs;
        return page;
    }

    private aboutPage(): Adw.PreferencesPage {
        const page = this.page('about', 'About', 'help-about-symbolic');
        const g = new Adw.PreferencesGroup();
        g.add(new Adw.ActionRow({title: _('Deskpulse'), subtitle: `${_('Version')} ${String(this.metadata['version-name'] ?? '')}`}));
        g.add(new Adw.ActionRow({title: _('Author'), subtitle: 'Ali Kenjo'}));
        g.add(new Adw.ActionRow({title: _('License'), subtitle: 'GPL-3.0-or-later'}));
        const link = new Adw.ActionRow({title: _('Source code and bug reports'), subtitle: 'https://github.com/ali-kenjo/deskpulse', activatable: true});
        link.connect('activated', () => Gtk.show_uri(null, 'https://github.com/ali-kenjo/deskpulse', Gdk.CURRENT_TIME));
        g.add(link);
        page.add(g);
        return page;
    }
}
