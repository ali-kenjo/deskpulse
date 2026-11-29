/**
 * Layout manager: widget instances, per-monitor-setup persistence, monitor changes,
 * default first-run layout and the glue that hands daemon data to the widgets.
 */
import type Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import {type WidgetType} from './constants.js';
import type {DaemonClient, Json, SpectrumFrame} from './daemonClient.js';
import {Prefs, isWidgetType, type LayoutFile, type WidgetRecord} from './settings.js';
import {CoverageWatcher, DesktopLayer, getMonitors, monitorSetupKey, type MonitorInfo} from './shellCompat.js';
import type {BlurService} from './theme/blur.js';
import type {ThemeManager} from './theme/theme.js';
import {SIZE_PRESETS, EXPANDED_SIZE} from './theme/tokens.js';
import {WidgetBase} from './widgets/base.js';
import {ClockWidget} from './widgets/clock.js';
import type {WidgetContext} from './widgets/context.js';
import {CpuWidget} from './widgets/cpu.js';
import {GpuWidget} from './widgets/gpu.js';
import {NetworkWidget} from './widgets/network.js';
import {RamWidget} from './widgets/ram.js';
import {VisualizerWidget} from './widgets/visualizer.js';

export interface LayoutServices {
    prefs: Prefs;
    theme: ThemeManager;
    client: DaemonClient;
    blur: BlurService;
    gettext: (s: string) => string;
}

function rid(type: string): string {
    return `${type}-${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}`;
}

export function create(type: WidgetType, ctx: WidgetContext, rec: WidgetRecord): WidgetBase {
    switch (type) {
    case 'cpu': return new CpuWidget(ctx, rec);
    case 'ram': return new RamWidget(ctx, rec);
    case 'gpu': return new GpuWidget(ctx, rec);
    case 'clock': return new ClockWidget(ctx, rec);
    case 'visualizer': return new VisualizerWidget(ctx, rec);
    case 'network': return new NetworkWidget(ctx, rec);
    }
}

export class LayoutManager implements WidgetContext {
    readonly layer: DesktopLayer;
    readonly widgets = new Map<string, WidgetBase>();
    prefs: Prefs;
    theme: ThemeManager;
    client: DaemonClient;
    blur: BlurService;
    _: (s: string) => string;
    private _monitors: MonitorInfo[] = [];
    private _setupKey = '';
    private _saveTimer = 0;
    private _selfWrite = false;
    private _statics: Json = {};
    private _caps: Record<string, Json> = {};
    private _undo: string[] = [];
    private _destroyed = false;
    onChange: (() => void) | null = null;

    constructor(s: LayoutServices) {
        this.prefs = s.prefs;
        this.theme = s.theme;
        this.client = s.client;
        this.blur = s.blur;
        this._ = s.gettext;
        this.layer = new DesktopLayer();
    }

    // ------------------------------------------------------------ WidgetContext

    statics(): Json {
        return this._statics;
    }

    capabilities(): Record<string, Json> {
        return this._caps;
    }

    setStatics(statics: Json, caps: Record<string, Json>): void {
        this._statics = statics;
        this._caps = caps;
        for (const w of this.widgets.values()) w.onStaticInfo();
    }

    get monitors(): MonitorInfo[] {
        return this._monitors;
    }

    monitorFor(rec: WidgetRecord): MonitorInfo | null {
        return this._monitors.find(m => m.connector === rec.monitor) ?? this._monitors.find(m => m.primary) ?? this._monitors[0] ?? null;
    }

    primary(): MonitorInfo | null {
        return this._monitors.find(m => m.primary) ?? this._monitors[0] ?? null;
    }

    saveLayout(): void {
        if (this._saveTimer) GLib.source_remove(this._saveTimer);
        this._saveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._saveTimer = 0;
            this.flush();
            return GLib.SOURCE_REMOVE;
        });
    }

    flush(): void {
        const file = this.prefs.readLayout();
        file.setups[this._setupKey] = this.records();
        file.last = this._setupKey;
        this._selfWrite = true;
        this.prefs.writeLayout(file);
        this._selfWrite = false;
    }

    raise(actor: Clutter.Actor): void {
        this.layer.actor.set_child_above_sibling(actor, null);
    }

    clampExpanded(rec: WidgetRecord, w: number, h: number): {x: number; y: number} {
        const mon = this.monitorFor(rec);
        if (!mon) return {x: rec.x, y: rec.y};
        const maxX = Math.max(0, mon.workArea.width - w - 8);
        const maxY = Math.max(0, mon.workArea.height - h - 8);
        return {x: Math.max(8, Math.min(rec.x, maxX)), y: Math.max(8, Math.min(rec.y, maxY))};
    }

    // ------------------------------------------------------------ records

    records(): WidgetRecord[] {
        return [...this.widgets.values()].map(w => ({...w.record, opts: {...w.record.opts}}));
    }

    private snapshotUndo(): void {
        this._undo.push(JSON.stringify(this.records()));
        if (this._undo.length > 50) this._undo.shift();
    }

    pushUndo(): void {
        this.snapshotUndo();
    }

    canUndo(): boolean {
        return this._undo.length > 0;
    }

    undo(): void {
        const last = this._undo.pop();
        if (!last) return;
        this.replaceAll(JSON.parse(last) as WidgetRecord[]);
        this.saveLayout();
        this.onChange?.();
    }

    // ------------------------------------------------------------ lifecycle

    init(): void {
        this._monitors = getMonitors();
        this._setupKey = monitorSetupKey(this._monitors);
        this.layer.resize();
        const file = this.prefs.readLayout();
        let recs = file.setups[this._setupKey];
        if (!recs) {
            const template = file.last ? file.setups[file.last] : undefined;
            recs = template ? this.adapt(template) : this.defaultLayout();
            file.setups[this._setupKey] = recs;
            file.last = this._setupKey;
            this._selfWrite = true;
            this.prefs.writeLayout(file);
            this._selfWrite = false;
        }
        this.replaceAll(recs);
        this.prefs.onChanged(['layout-json'], () => this.onExternalLayout());
    }

    private adapt(template: WidgetRecord[]): WidgetRecord[] {
        const prim = this.primary();
        return template.map(r => ({...r, opts: {...r.opts}, monitor: this._monitors.some(m => m.connector === r.monitor) ? r.monitor : (prim?.connector ?? r.monitor)}));
    }

    private onExternalLayout(): void {
        if (this._selfWrite || this._destroyed) return;
        const file = this.prefs.readLayout();
        const recs = file.setups[this._setupKey];
        if (!recs) {
            // The layout was cleared from Settings ("Reset layout"): lay out the defaults again.
            this.replaceAll(this.defaultLayout());
            this.flush();
            this.onChange?.();
            return;
        }
        // Rebuild only widgets whose options changed; add and remove the rest.
        const have = new Map(this.widgets);
        const keep = new Set<string>();
        for (const r of recs) {
            const w = have.get(r.id);
            keep.add(r.id);
            if (!w) {
                this.addWidget(r);
            } else if (JSON.stringify(w.record.opts) !== JSON.stringify(r.opts) || w.record.size !== r.size || w.record.w !== r.w || w.record.h !== r.h) {
                const wasExp = w.expanded;
                this.removeWidget(r.id, false);
                this.addWidget(r);
                if (wasExp) this.widgets.get(r.id)?.setExpanded(true);
            } else {
                w.record.monitor = r.monitor;
                w.record.x = r.x;
                w.record.y = r.y;
                w.applyGeometry();
            }
        }
        for (const id of [...this.widgets.keys()]) if (!keep.has(id)) this.removeWidget(id, false);
        this.onChange?.();
    }

    private replaceAll(recs: WidgetRecord[]): void {
        for (const id of [...this.widgets.keys()]) this.removeWidget(id, false);
        for (const r of recs) if (isWidgetType(r.type)) this.addWidget(r);
    }

    addWidget(rec: WidgetRecord): WidgetBase {
        const w = create(rec.type, this, rec);
        this.widgets.set(rec.id, w);
        this.layer.actor.add_child(w.actor);
        w.build();
        w.start();
        w.applyGeometry();
        this.onChange?.();
        return w;
    }

    removeWidget(id: string, save = true): void {
        const w = this.widgets.get(id);
        if (!w) return;
        this.widgets.delete(id);
        w.destroy();
        if (save) this.saveLayout();
        this.onChange?.();
    }

    /** Add a widget of `type` in a free spot on the primary monitor. */
    addNew(type: WidgetType): WidgetBase | null {
        const mon = this.primary();
        if (!mon) return null;
        this.snapshotUndo();
        const size = type === 'visualizer' ? 'M' : 'M';
        const dim = WidgetBase.presetSize(type, size);
        const spot = this.findFreeSpot(mon, dim.w * this.prefs.scale, dim.h * this.prefs.scale);
        const opts: Record<string, unknown> = type === 'visualizer' ? {design: this.prefs.str('audio-default-style')} : {};
        const rec: WidgetRecord = {id: rid(type), type, monitor: mon.connector, x: spot.x, y: spot.y, w: dim.w, h: dim.h, size, opts};
        const w = this.addWidget(rec);
        this.saveLayout();
        return w;
    }

    findFreeSpot(mon: MonitorInfo, w: number, h: number): {x: number; y: number} {
        const rects = [...this.widgets.values()].filter(x => x.record.monitor === mon.connector).map(x => ({x: x.record.x, y: x.record.y, ...x.footprint()}));
        const step = 24;
        for (let y = 24; y + h < mon.workArea.height; y += step) {
            for (let x = 24; x + w < mon.workArea.width; x += step) {
                if (!rects.some(r => x < r.x + r.w + 8 && x + w + 8 > r.x && y < r.y + r.h + 8 && y + h + 8 > r.y)) return {x, y};
            }
        }
        return {x: Math.max(0, (mon.workArea.width - w) / 2), y: Math.max(0, (mon.workArea.height - h) / 2)};
    }

    /** Tidy default layout on the right side of the primary monitor. */
    defaultLayout(): WidgetRecord[] {
        const mon = this.primary();
        if (!mon) return [];
        const s = this.prefs.scale;
        const order: Array<[WidgetType, string]> = [['clock', 'M'], ['cpu', 'M'], ['ram', 'M'], ['network', 'M'], ['visualizer', 'M'], ['gpu', 'M']];
        const out: WidgetRecord[] = [];
        const margin = 20;
        const gap = 12;
        let col = 0;
        let y = margin;
        let colRight = mon.workArea.width - margin;
        let colMaxW = 0;
        for (const [type, size] of order) {
            const d = WidgetBase.presetSize(type, size);
            const fw = d.w * s;
            const fh = d.h * s;
            if (y + fh + margin > mon.workArea.height && y > margin) {
                col++;
                colRight -= colMaxW + gap;
                y = margin;
                colMaxW = 0;
            }
            colMaxW = Math.max(colMaxW, fw);
            const x = Math.max(margin, colRight - fw);
            out.push({
                id: rid(type), type, monitor: mon.connector, x: Math.round(x / 8) * 8, y: Math.round(y / 8) * 8,
                w: d.w, h: d.h, size: size as WidgetRecord['size'],
                opts: type === 'visualizer' ? {design: 'pillars', variant: 'rise'} : {},
            });
            y += fh + gap;
            void col;
        }
        return out;
    }

    resetLayout(): void {
        this.snapshotUndo();
        this.replaceAll(this.defaultLayout());
        this.saveLayout();
    }

    // ------------------------------------------------------------ monitors and theme

    onMonitorsChanged(): void {
        const newMons = getMonitors();
        const key = monitorSetupKey(newMons);
        // Save under the old setup first so unplugging never loses positions.
        this.flush();
        this._monitors = newMons;
        this.layer.resize();
        this.layer.restack();
        if (key !== this._setupKey) {
            const file = this.prefs.readLayout();
            this._setupKey = key;
            let recs = file.setups[key];
            if (!recs) {
                // Unseen setup: keep every widget on its monitor if it still exists, else on the primary monitor.
                recs = this.adapt(this.records());
                file.setups[key] = recs;
            }
            file.last = key;
            this._selfWrite = true;
            this.prefs.writeLayout(file);
            this._selfWrite = false;
            this.replaceAll(recs);
        } else {
            this.reapplyAll();
        }
    }

    reapplyAll(): void {
        for (const w of this.widgets.values()) {
            w.applyGeometry();
            w.requestBackdrop();
        }
    }

    themeChanged(): void {
        for (const w of this.widgets.values()) {
            w.applyTheme();
            w.applyOpacity();
        }
    }

    updateReactivity(): void {
        for (const w of this.widgets.values()) w.updateReactivity();
    }

    hasVisualizers(): boolean {
        for (const w of this.widgets.values()) if (w instanceof VisualizerWidget) return true;
        return false;
    }

    wallpaperChanged(): void {
        this.blur.invalidate();
        for (const w of this.widgets.values()) w.requestBackdrop();
    }

    // ------------------------------------------------------------ data routing

    snapshot(d: Json): void {
        for (const w of this.widgets.values()) {
            try {
                w.onSnapshot(d);
            } catch (e) {
                console.error(`Deskpulse widget ${w.record.id}: ${e instanceof Error ? e.stack : e}`);
            }
        }
        if (typeof d['on_battery'] === 'boolean') {
            for (const w of this.widgets.values()) if (w instanceof VisualizerWidget) w.setOnBattery(d['on_battery'] as boolean);
        }
    }

    spectrum(id: string, frame: SpectrumFrame): void {
        for (const w of this.widgets.values()) if (w instanceof VisualizerWidget) w.onSpectrum(id, frame);
    }

    media(state: Json): void {
        for (const w of this.widgets.values()) if (w instanceof VisualizerWidget) w.onMedia(state);
    }

    daemonAvailable(): void {
        for (const w of this.widgets.values()) w.daemonAvailable();
    }

    /** "Show now playing" was switched: the visualizers subscribe to (or leave) the media topic. */
    mediaSettingChanged(): void {
        for (const w of this.widgets.values()) if (w instanceof VisualizerWidget) w.mediaSettingChanged();
    }

    /** Global audio defaults changed (fps, sensitivity, source): notify live visualizers. */
    audioSettingsChanged(): void {
        for (const w of this.widgets.values()) if (w instanceof VisualizerWidget) w.onOptionsChanged();
    }

    setCovered(): void {
        for (const w of this.widgets.values()) {
            if (!(w instanceof VisualizerWidget)) continue;
            const mon = this.monitorFor(w.record);
            if (!mon) continue;
            const fp = w.footprint();
            w.setCovered(
                CoverageWatcher.isCovered({x: mon.workArea.x + w.record.x, y: mon.workArea.y + w.record.y, width: fp.w, height: fp.h}),
            );
        }
    }

    collapseAll(except?: WidgetBase): void {
        for (const w of this.widgets.values()) if (w !== except && w.expanded) w.setExpanded(false);
    }

    destroy(): void {
        this._destroyed = true;
        if (this._saveTimer) {
            GLib.source_remove(this._saveTimer);
            this._saveTimer = 0;
            this.flush();
        }
        for (const w of this.widgets.values()) w.destroy();
        this.widgets.clear();
        this.layer.destroy();
    }

    get presetKeys(): string[] {
        return Object.keys(SIZE_PRESETS).concat(Object.keys(EXPANDED_SIZE));
    }

    get file(): LayoutFile {
        return this.prefs.readLayout();
    }
}
