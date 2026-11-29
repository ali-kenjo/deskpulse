/** Common card behaviour: surface, backdrop, compact and expanded views, sizes, subscriptions. */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import type {Json, SubSpec, Subscription} from '../daemonClient.js';
import {optBool, optNum, optStr, type WidgetRecord} from '../settings.js';
import {EXPANDED_SIZE, SIZE_PRESETS, type Color} from '../theme/tokens.js';
import type {Palette, SurfaceOverrides, TextMode} from '../theme/theme.js';
import type {Series} from '../series.js';
import type {Ctx} from '../draw.js';
import type {WidgetContext} from './context.js';
import {WIDGET_TYPES} from '../constants.js';

export type Level = 'normal' | 'warn' | 'crit';

export function level(v: number | null | undefined, warn: number, crit: number): Level {
    if (v === null || v === undefined) return 'normal';
    return v >= crit ? 'crit' : v >= warn ? 'warn' : 'normal';
}

export abstract class WidgetBase {
    readonly actor: St.Widget;
    readonly record: WidgetRecord;
    protected readonly ctx: WidgetContext;
    protected readonly body: St.BoxLayout;
    protected readonly headerBox: St.BoxLayout;
    protected readonly titleLabel: St.Label;
    protected readonly badgeBox: St.BoxLayout;
    protected readonly compact: St.BoxLayout;
    protected readonly detail: St.BoxLayout;
    protected readonly detailScroll: St.ScrollView;

    expanded = false;
    editing = false;
    protected sub: Subscription | null = null;
    protected canvases: St.DrawingArea[] = [];
    protected palette: Palette;
    private _textMode: TextMode | null = null;
    private _backdropUri = '';
    private _backdropToken = 0;
    private _backdropTimer = 0;
    private _destroyed = false;
    private _expandedRect: {w: number; h: number} | null = null;
    private _savedPos: {x: number; y: number} | null = null;

    constructor(ctx: WidgetContext, record: WidgetRecord) {
        this.ctx = ctx;
        this.record = record;
        this.palette = ctx.theme.palette();
        this.actor = new St.Widget({
            style_class: 'dp-card',
            reactive: true,
            layout_manager: new Clutter.BinLayout(),
            name: `deskpulse-${record.id}`,
        });
        this.body = new St.BoxLayout({vertical: true, x_expand: true, y_expand: true, style: 'padding: 14px 16px 14px 16px; spacing: 4px;'});
        this.headerBox = new St.BoxLayout({x_expand: true, style: 'spacing: 8px;'});
        this.titleLabel = new St.Label({style_class: 'dp-title', y_align: Clutter.ActorAlign.CENTER, x_expand: true, text: ''});
        this.badgeBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 6px;'});
        this.headerBox.add_child(this.titleLabel);
        this.headerBox.add_child(this.badgeBox);
        this.compact = new St.BoxLayout({vertical: true, x_expand: true, y_expand: true});
        this.detail = new St.BoxLayout({vertical: true, x_expand: true, style: 'padding-right: 6px;'});
        this.detailScroll = new St.ScrollView({
            x_expand: true,
            y_expand: true,
            visible: false,
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this.detailScroll.set_child(this.detail);
        this.body.add_child(this.headerBox);
        this.body.add_child(this.compact);
        this.body.add_child(this.detailScroll);
        this.actor.add_child(this.body);
    }

    // ------------------------------------------------------------ to implement

    /** Upper-case card title. */
    abstract get title(): string;
    abstract topics(): string[];
    protected abstract buildCompact(box: St.BoxLayout): void;
    protected abstract buildDetail(box: St.BoxLayout): void;
    abstract onSnapshot(d: Json): void;

    /** Topics that need extra (expensive) data while the expanded view is open. */
    protected expandedTopics(): string[] {
        return this.topics();
    }

    /** Metrics for graphs: [daemon metric, series]. Seeded from daemon history. */
    protected historySeries(): Array<[string, Series]> {
        return [];
    }

    protected audioSpec(): SubSpec['audio'] {
        return null;
    }

    /** Opt-in low-cadence telemetry for always-visible compact info sections. */
    protected wantProcs(): boolean {
        return false;
    }
    protected wantLatency(): boolean {
        return false;
    }
    protected wantGpuDetails(): boolean {
        return false;
    }
    /** True when the widget contains interactive controls (such as Halo media buttons) in locked mode. */
    protected needsLockedPointer(): boolean {
        return false;
    }

    /** Called when options changed from Settings. */
    onOptionsChanged(): void {
        this.refreshAll();
    }

    /** Called after the expanded state toggled. */
    protected onExpandedChanged(): void {
        // optional
    }

    protected onDaemonAvailable(): void {
        void this.seedHistory();
    }

    /** Static hardware info arrived or changed. */
    onStaticInfo(): void {
        // optional
    }

    /** Daemon appeared (again): refetch history. */
    daemonAvailable(): void {
        this.onDaemonAvailable();
    }

    /** Subclass hook for live visual refresh after theme or option change. */
    protected refreshAll(): void {
        this.repaintAll();
    }

    // ------------------------------------------------------------ lifecycle

    build(): void {
        this.titleLabel.text = this.title.toUpperCase();
        this.buildCompact(this.compact);
        this.buildDetail(this.detail);
        this.applyGeometry();
        this.applyTheme();
        this.applyOpacity();
        this.updateReactivity();
    }

    /** In locked mode with click-action = 'none', widgets become true click-through so desktop/DING clicks pass straight through. */
    updateReactivity(): void {
        this.actor.reactive = this.editing || this.expanded || this.ctx.prefs.str('click-action') !== 'none' || this.needsLockedPointer();
    }

    start(): void {
        this.subscribeData();
        void this.seedHistory();
    }

    /** (Re)open the daemon subscription. */
    protected subscribeData(): void {
        this.sub?.close();
        this.sub = this.ctx.client.subscribe(this.spec());
    }

    /** Stop consuming data (lock screen): the daemon goes idle when nobody is subscribed. */
    pause(): void {
        this.sub?.close();
        this.sub = null;
    }

    resume(): void {
        if (!this.sub) this.subscribeData();
        void this.seedHistory();
    }

    private spec(): SubSpec {
        const pollMs = 1000;
        return {
            topics: this.topics(),
            expanded: this.expanded ? this.expandedTopics() : [],
            intervalMs: pollMs,
            audio: this.audioSpec() ?? null,
            wantProcs: this.wantProcs(),
            wantLatency: this.wantLatency(),
            wantGpuDetails: this.wantGpuDetails(),
        };
    }

    updateSubscription(): void {
        this.sub?.update(this.spec());
    }

    async seedHistory(): Promise<void> {
        const list = this.historySeries();
        if (list.length === 0 || !this.ctx.client.available) return;
        await Promise.all(
            list.map(async ([metric, series]) => {
                try {
                    series.setHistory(await this.ctx.client.getHistory(metric, 3600));
                } catch {
                    // daemon not ready; live samples fill the graph
                }
            }),
        );
        if (!this._destroyed) this.repaintAll();
    }

    protected get isDestroyed(): boolean {
        return this._destroyed;
    }

    destroy(): void {
        this._destroyed = true;
        if (this._backdropTimer) GLib.source_remove(this._backdropTimer);
        this._backdropTimer = 0;
        this.sub?.close();
        this.sub = null;
        this.actor.destroy();
    }

    // ------------------------------------------------------------ options

    protected optNum(k: string, d: number): number {
        return optNum(this.record.opts, k, d);
    }
    protected optStr(k: string, d: string): string {
        return optStr(this.record.opts, k, d);
    }
    protected optBool(k: string, d: boolean): boolean {
        return optBool(this.record.opts, k, d);
    }
    /** Shown-field switch (default on). */
    protected show(field: string): boolean {
        return optBool(this.record.opts, `show-${field}`, true);
    }
    /** Graph window in seconds (1, 5, 15 or 60 minutes). */
    protected get graphWindow(): number {
        const m = this.optNum('graph-minutes', 5);
        return ([1, 5, 15, 60].includes(m) ? m : 5) * 60;
    }
    protected threshold(name: 'warn' | 'crit', metric: string, d: number): number {
        return this.optNum(`${name}-${metric}`, d);
    }

    // ------------------------------------------------------------ geometry

    get scale(): number {
        return this.ctx.prefs.scale;
    }

    /** Logical (unscaled) size of the card in its current state. */
    logicalSize(): {w: number; h: number} {
        if (this.expanded) {
            const e = EXPANDED_SIZE[this.record.type] ?? {w: 400, h: 480};
            return {w: Math.max(e.w, this.record.w), h: Math.max(e.h, this.record.h)};
        }
        return {w: this.record.w, h: this.record.h};
    }

    applyGeometry(): void {
        const mon = this.ctx.monitorFor(this.record);
        const s = this.scale;
        const {w, h} = this.logicalSize();
        this.actor.set_pivot_point(0, 0);
        this.actor.set_scale(s, s);
        this.actor.set_size(w, h);
        if (mon) {
            const p = this._savedPos ?? {x: this.record.x, y: this.record.y};
            this.actor.set_position(mon.workArea.x + p.x, mon.workArea.y + p.y);
        }
        this.updateCanvasRedraw();
    }

    /** Size on screen after scaling. */
    footprint(): {w: number; h: number} {
        const {w, h} = this.logicalSize();
        return {w: w * this.scale, h: h * this.scale};
    }

    static presetSize(type: string, size: string): {w: number; h: number} {
        const t = SIZE_PRESETS[type] ?? {};
        return t[size] ?? t['M'] ?? {w: 264, h: 168};
    }

    setExpanded(on: boolean): void {
        if (on === this.expanded) return;
        this.expanded = on;
        const mon = this.ctx.monitorFor(this.record);
        if (on) {
            this.ctx.raise(this.actor);
            this._savedPos = null;
            this.compact.visible = true;
        }
        this.updateSubscription();
        const {w, h} = this.logicalSize();
        const dur = this.ctx.theme.animationsEnabled ? 200 : 0;
        let target = {x: this.record.x, y: this.record.y};
        if (on) {
            const fp = {w: w * this.scale, h: h * this.scale};
            target = this.ctx.clampExpanded(this.record, fp.w, fp.h);
            this._savedPos = target;
        } else {
            this._savedPos = null;
        }
        this.detailScroll.visible = on;
        this.compact.y_expand = !on;
        this._expandedRect = on ? {w, h} : null;
        if (mon) {
            this.actor.remove_all_transitions();
            this.actor.ease({
                x: mon.workArea.x + target.x,
                y: mon.workArea.y + target.y,
                width: w,
                height: h,
                duration: dur,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (this._destroyed) return;
                    this.updateCanvasRedraw();
                    this.requestBackdrop();
                },
            });
        }
        this.updateReactivity();
        this.onExpandedChanged();
        this.refreshAll();
    }

    get isExpandedRect(): boolean {
        return this._expandedRect !== null;
    }

    // ------------------------------------------------------------ surface

    protected surfaceOverrides(): SurfaceOverrides {
        const bg = this.record.opts['bg-opacity'];
        const border = this.record.opts['show-border'];
        return {
            bgOpacity: typeof bg === 'number' && Number.isFinite(bg) ? bg : undefined,
            showBorder: typeof border === 'boolean' ? border : undefined,
        };
    }

    applyOpacity(): void {
        const global_ = this.ctx.prefs.int('opacity') / 100;
        const mine = this.optNum('opacity', 100) / 100;
        this.actor.opacity = Math.round(255 * Math.min(1, Math.max(0.1, global_ * mine)));
    }

    /** Re-apply palette, surface CSS and the blurred backdrop. */
    applyTheme(): void {
        const mode = this._textMode ?? undefined;
        this.palette = this.ctx.theme.palette(mode);
        const light = this.palette.dark; // light text
        this.actor.remove_style_class_name(light ? 'dp-dark' : 'dp-light');
        this.actor.add_style_class_name(light ? 'dp-light' : 'dp-dark');
        this.restyle();
        this.requestBackdrop();
        this.refreshAll();
    }

    protected restyle(): void {
        const surf = this.ctx.theme.surface(this.surfaceOverrides());
        if (surf.floatingText) this.actor.add_style_class_name('dp-floating');
        else this.actor.remove_style_class_name('dp-floating');
        let css = surf.css;
        if (this._backdropUri && surf.useBlur) {
            css += ` background-image: url("${this._backdropUri}"); background-size: cover;`;
        } else if (surf.useBlur) {
            const t = surf.tint;
            const a = Math.min(0.85, Math.max(surf.tintAlpha, surf.blurAlpha * 0.45));
            css += a > 0.005
                ? ` background-color: rgba(${Math.round(t.r * 255)},${Math.round(t.g * 255)},${Math.round(t.b * 255)},${a.toFixed(3)});`
                : ' background-color: transparent;';
        }
        this.actor.set_style(css);
    }

    /** Debounced re-render of the static blurred backdrop (or wallpaper luminance check for clear cards). */
    requestBackdrop(): void {
        if (!this.ctx.theme.frosted) {
            this._backdropUri = '';
            this.restyle();
            return;
        }
        if (this._backdropTimer) GLib.source_remove(this._backdropTimer);
        this._backdropTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 120, () => {
            this._backdropTimer = 0;
            void this.renderBackdrop();
            return GLib.SOURCE_REMOVE;
        });
    }

    private async renderBackdrop(): Promise<void> {
        const mon = this.ctx.monitorFor(this.record);
        if (!mon || this._destroyed) return;
        const token = ++this._backdropToken;
        const {w, h} = this.footprint();
        const x = (this._savedPos?.x ?? this.record.x) + (mon.workArea.x - mon.geometry.x);
        const y = (this._savedPos?.y ?? this.record.y) + (mon.workArea.y - mon.geometry.y);
        try {
            const res = await this.ctx.blur.render(this.record.id, mon, {x, y, width: w, height: h}, this.surfaceOverrides());
            if (this._destroyed || token !== this._backdropToken) return;
            if (!res) {
                this._backdropUri = '';
            } else {
                this._backdropUri = res.uri;
                const prev = this._textMode;
                // Hysteresis around the middle so text colour never flickers.
                if (res.luminance < 0.34) this._textMode = 'light';
                else if (res.luminance > 0.46) this._textMode = 'dark';
                else this._textMode ??= this.ctx.theme.dark ? 'light' : 'dark';
                if (prev !== this._textMode) {
                    this.palette = this.ctx.theme.palette(this._textMode ?? undefined);
                    const light = this.palette.dark;
                    this.actor.remove_style_class_name(light ? 'dp-dark' : 'dp-light');
                    this.actor.add_style_class_name(light ? 'dp-light' : 'dp-dark');
                    this.refreshAll();
                }
            }
            this.restyle();
        } catch (e) {
            console.warn(`Deskpulse: backdrop failed: ${e instanceof Error ? e.message : e}`);
        }
    }

    // ------------------------------------------------------------ drawing helpers

    /** Create a Cairo canvas that redraws through `draw`. */
    protected canvas(height: number, draw: (cr: Ctx, w: number, h: number) => void, expand = true): St.DrawingArea {
        const area = new St.DrawingArea({x_expand: expand, y_expand: false, height});
        area.connect('repaint', a => {
            const cr = a.get_context() as unknown as Ctx;
            const [w, h] = a.get_surface_size();
            try {
                draw(cr, w, h);
            } catch (e) {
                console.error(`Deskpulse draw error: ${e instanceof Error ? e.stack : e}`);
            }
            (cr as unknown as {$dispose(): void}).$dispose();
        });
        this.canvases.push(area);
        area.connect('destroy', () => {
            this.canvases = this.canvases.filter(c => c !== area);
        });
        return area;
    }

    protected repaintAll(): void {
        for (const c of this.canvases) c.queue_repaint();
    }

    protected updateCanvasRedraw(): void {
        this.repaintAll();
    }

    protected color(level: Level): Color {
        return this.ctx.theme.statusColor(this.palette, level);
    }

    protected styleClassFor(l: Level): string {
        return l === 'crit' ? 'dp-crit' : l === 'warn' ? 'dp-warn' : '';
    }

    protected setLevelClass(label: St.Widget, l: Level): void {
        label.remove_style_class_name('dp-warn');
        label.remove_style_class_name('dp-crit');
        const c = this.styleClassFor(l);
        if (c) label.add_style_class_name(c);
    }

    /** Hide serials, MAC and IP addresses while privacy mode is on. */
    protected privacy(text: string | null | undefined): string {
        if (!text) return '–';
        return this.ctx.prefs.privacy ? '••••••' : text;
    }

    static isType(t: string): boolean {
        return (WIDGET_TYPES as readonly string[]).includes(t);
    }
}
