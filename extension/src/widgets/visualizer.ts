/** Sound visualizer: Pillars, Silk, Halo, Aurora, Oscilloscope and Soundwave, with universal rotation. */
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import type {AudioSpec, Json, Levels, SpectrumFrame} from '../daemonClient.js';
import {bar, type Ctx} from '../draw.js';
import {clamp} from '../format.js';
import {decodeScaled, rgbBytes} from '../imageUtil.js';
import type {WidgetRecord} from '../settings.js';
import {Aurora} from '../viz/aurora.js';
import {BeatLimiter, ColorSource, medianCut, type ColorMode, type Design, type VizEnv, type VizInput} from '../viz/common.js';
import {Halo} from '../viz/halo.js';
import {Oscilloscope, type OscilloscopeVariant} from '../viz/oscilloscope.js';
import {Pillars, type PillarsVariant} from '../viz/pillars.js';
import {normalizeAngle, rotatedBox} from '../viz/rotation.js';
import {Silk, type SilkVariant} from '../viz/silk.js';
import {Soundwave, type SoundwaveVariant} from '../viz/soundwave.js';
import {WidgetBase} from './base.js';
import type {WidgetContext} from './context.js';
import {hbox, lbl, vbox} from './kit.js';
import {mediaControls, NowPlaying} from './nowplaying.js';

export type DesignName = 'pillars' | 'silk' | 'halo' | 'aurora' | 'oscilloscope' | 'soundwave';

const DESIGNS: DesignName[] = ['pillars', 'silk', 'halo', 'aurora', 'oscilloscope', 'soundwave'];

export class VisualizerWidget extends WidgetBase {
    private _design: Design;
    private _name: DesignName;
    private _colors = new ColorSource();
    private _input: VizInput;
    private _lastSoundAt = 0;
    private _timeline: Clutter.Timeline | null = null;
    private _running = false;
    private _lastDraw = 0;
    /** Monotonic ms of the last frame the loop produced (for the watchdog). */
    private _lastFrameAt = 0;
    private _watchdog = 0;
    private _guardIdle = 0;
    private _frameErrors = 0;
    private _limiter = new BeatLimiter();
    private _covered = false;
    private _onBattery = false;
    private _area!: St.DrawingArea;
    private _haloBox: St.Widget | null = null;
    private _small: Cairo.ImageSurface | null = null;
    private _smallCtx: Cairo.Context | null = null;
    private _cover: St.Widget | null = null;
    private _media: Json = {present: false};
    private _mediaStamp = Date.now();
    private _mediaTitle: St.Label | null = null;
    private _mediaArtist: St.Label | null = null;
    private _controlsUpdate: ((s: Json) => void) | null = null;
    private _nowPlaying: NowPlaying | null = null;
    private _infoBar: St.BoxLayout | null = null;
    private _infoThumb: St.Widget | null = null;
    private _infoTitle: St.Label | null = null;
    private _infoMeta: St.Label | null = null;
    private _infoProg: St.DrawingArea | null = null;
    private _infoProgTimer = 0;
    private _artPath = '';
    private _bandsKey = '';
    private _canvasW = 300;
    private _canvasH = 100;
    private _clock = 0;
    private _bass = 0;
    private _loopTimer = 0;
    private _loopMode: 'timeline' | 'timer' | null = null;
    private _loopFps = 0;
    private _artCancel = new Gio.Cancellable();
    private _drawMsEma = 0;
    private _guardCap = false;

    constructor(ctx: WidgetContext, rec: WidgetRecord) {
        super(ctx, rec);
        const n = rec.opts['design'];
        this._name = DESIGNS.includes(n as DesignName) ? (n as DesignName) : (ctx.prefs.str('audio-default-style') as DesignName);
        if (!DESIGNS.includes(this._name)) this._name = 'pillars';
        this._design = this.makeDesign(this._name);
        this._input = {
            bands: new Float32Array(256),
            right: new Float32Array(256),
            wave: new Float32Array(256),
            waveRight: new Float32Array(256),
            waveLen: 64,
            bass: 0,
            lowMid: 0,
            highMid: 0,
            treble: 0,
            rms: 0,
            peak: 0,
            beat: 0,
            idleMix: 1,
            active: false,
            paused: false,
        };
    }

    get title(): string {
        return this.ctx._('Sound');
    }

    topics(): string[] {
        return this.nowPlayingOn() ? ['media'] : [];
    }

    protected override needsLockedPointer(): boolean {
        return this._name === 'halo';
    }

    private nowPlayingOn(): boolean {
        return this.ctx.prefs.bool('media-enabled') && (this._name === 'halo' || this.optBool('now-playing', true) || this.showInfoBar());
    }

    private showInfoBar(): boolean {
        if (this._name === 'halo' || this.isEdgeStrip) return false;
        if (this.record.h < 120 || this.record.w < 170) return false;
        return this.optBool('show-info-bar', true);
    }

    private get rotationDeg(): number {
        if (this.isEdgeStrip) {
            const e = this.optStr('edge', 'bottom');
            if (e === 'top') return 180;
            if (e === 'left') return 90;
            if (e === 'right') return 270;
            return 0;
        }
        return normalizeAngle(this.optNum('rotation', 0));
    }

    private makeDesign(n: DesignName): Design {
        switch (n) {
        case 'silk': {
            const s = new Silk();
            const v = this.optStr('variant', 'single');
            s.variant = (v === 'stereo' ? 'stereo' : 'single') as SilkVariant;
            return s;
        }
        case 'halo': {
            const h = new Halo();
            h.variant = this.optStr('variant', 'spokes') === 'ring' ? 'ring' : 'spokes';
            h.baseAngle = (this.rotationDeg * Math.PI) / 180;
            return h;
        }
        case 'aurora':
            return new Aurora();
        case 'oscilloscope': {
            const o = new Oscilloscope();
            const v = this.optStr('variant', 'line');
            o.variant = (v === 'dual' || v === 'fill' ? v : 'line') as OscilloscopeVariant;
            return o;
        }
        case 'soundwave': {
            const sw = new Soundwave();
            const v = this.optStr('variant', 'mirror');
            sw.variant = (v === 'mountain' ? 'mountain' : 'mirror') as SoundwaveVariant;
            return sw;
        }
        default: {
            const p = new Pillars();
            const v = this.optStr('variant', 'rise');
            p.variant = (v === 'mirror' || v === 'led' ? v : 'rise') as PillarsVariant;
            return p;
        }
        }
    }

    private get colorMode(): ColorMode {
        const m = this.optStr('color-mode', this._name === 'halo' ? 'album' : 'accent');
        return m === 'spectrum' || m === 'album' ? m : 'accent';
    }

    private get isEdgeStrip(): boolean {
        return this._name === 'aurora' && this.optStr('variant', 'card') === 'edge';
    }

    private get stereo(): boolean {
        return (
            (this._name === 'silk' && this.optStr('variant', 'single') === 'stereo') ||
            (this._name === 'oscilloscope' && this.optStr('variant', 'line') === 'dual')
        );
    }

    private get audioMode(): 'spectrum' | 'waveform' {
        return this._name === 'oscilloscope' ? 'waveform' : 'spectrum';
    }

    private get fps(): number {
        let f = clamp(Math.round(this.optNum('fps', this.ctx.prefs.int('audio-fps'))), 10, 60);
        if (this._onBattery || !this.ctx.theme.animationsEnabled || this._guardCap) f = Math.min(f, 30);
        return f;
    }

    private drawDims(): {w: number; h: number} {
        if (this._name === 'halo') return {w: this._canvasW, h: this._canvasH};
        const rb = rotatedBox(this._canvasW, this._canvasH, this.rotationDeg);
        return {w: rb.drawW, h: rb.drawH};
    }

    protected override audioSpec(): AudioSpec {
        const {w, h} = this.drawDims();
        return {
            source: this.optStr('source', this.ctx.prefs.str('audio-source')) || 'default',
            bands: clamp(this._design.bandCount(w, h), 4, 256),
            fmin: this.optNum('fmin', 30),
            fmax: this.optNum('fmax', 16000),
            stereo: this.stereo,
            fps: this.fps,
            gain: this.optNum('sensitivity', this.ctx.prefs.dbl('audio-sensitivity')),
            mode: this.audioMode,
        };
    }

    override build(): void {
        super.build();
        this.headerBox.visible = false;
        this.body.style = `padding: ${this.isEdgeStrip ? 0 : 10}px; spacing: 4px;`;
        this.restyle();
    }

    protected override restyle(): void {
        if (this.isEdgeStrip) {
            this.actor.set_style('background-color: transparent; border: none; box-shadow: none;');
            return;
        }
        super.restyle();
    }

    // ------------------------------------------------------------ geometry

    override applyGeometry(): void {
        if (this.isEdgeStrip) {
            const mon = this.ctx.monitorFor(this.record);
            if (mon) {
                const s = this.scale;
                const wa = mon.workArea;
                const edge = this.optStr('edge', 'bottom');
                if (edge === 'left' || edge === 'right') {
                    this.record.w = this.record.w > 240 ? 112 : Math.max(80, this.record.w);
                    this.record.h = Math.round(wa.height / s);
                    this.record.y = 0;
                    this.record.x = edge === 'left' ? 0 : Math.round(wa.width - this.record.w * s);
                } else {
                    this.record.w = Math.round(wa.width / s);
                    this.record.h = this.record.h > 240 ? 120 : Math.max(80, this.record.h);
                    this.record.x = 0;
                    this.record.y = edge === 'top' ? 0 : Math.round(wa.height - this.record.h * s);
                }
            }
        }
        super.applyGeometry();
    }

    protected buildCompact(box: St.BoxLayout): void {
        const halo = this._name === 'halo';
        if (!halo) {
            this._area = this.makeArea(true);
            box.add_child(this._area);
            if (this.showInfoBar()) this.buildInfoBar(box);
            return;
        }
        const horizontal = this.record.w > this.record.h * 1.25;
        const side = horizontal ? Math.max(96, this.record.h - 24) : clamp(this.record.h - 32 - 116, 110, this.record.w - 24);
        const wrap = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: side, height: side, x_align: horizontal ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._area = this.makeArea(false);
        this._area.set_size(side, side);
        this._cover = new St.Widget({style: 'border-radius: 999px;', reactive: false});
        wrap.add_child(this._area);
        wrap.add_child(this._cover);
        this._haloBox = wrap;
        this._canvasW = this._canvasH = side;
        const text = vbox(2, {y_align: Clutter.ActorAlign.CENTER, x_align: horizontal ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER});
        this._mediaTitle = lbl(this.ctx._('Nothing playing'), 'dp-mid', {x_align: horizontal ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER}, true);
        this._mediaArtist = lbl('', 'dp-small dp-dim', {x_align: horizontal ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER}, true);
        text.add_child(this._mediaTitle);
        text.add_child(this._mediaArtist);
        const ctl = mediaControls(this.ctx, () => this._media);
        this._controlsUpdate = ctl.update;
        ctl.box.x_align = horizontal ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER;
        if (horizontal) {
            const row = hbox(12, {y_expand: true, y_align: Clutter.ActorAlign.CENTER});
            row.add_child(wrap);
            const col = vbox(6, {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            col.add_child(text);
            col.add_child(ctl.box);
            row.add_child(col);
            box.add_child(row);
        } else {
            const col = vbox(4, {y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            col.add_child(wrap);
            col.add_child(text);
            col.add_child(ctl.box);
            box.add_child(col);
        }
    }

    /** Non-clickable compact Now Playing footer strip (auto-hides when nothing is playing). */
    private buildInfoBar(box: St.BoxLayout): void {
        const barBox = vbox(3, {style_class: 'dp-section', visible: false});
        const row = hbox(8, {y_align: Clutter.ActorAlign.CENTER});
        this._infoThumb = new St.Widget({width: 24, height: 24, style: 'border-radius: 6px; background-color: rgba(128,128,128,0.22);'});
        const col = vbox(0, {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._infoTitle = lbl('', 'dp-tiny', {}, true);
        this._infoMeta = lbl('', 'dp-micro dp-dim', {}, true);
        col.add_child(this._infoTitle);
        col.add_child(this._infoMeta);
        row.add_child(this._infoThumb);
        row.add_child(col);
        barBox.add_child(row);
        this._infoProg = this.canvas(3, (cr, w, h) => {
            const len = (this._media['length_us'] as number | null) ?? 0;
            const pos = this.mediaPosition();
            bar(cr, 0, 0, w, h, len > 0 ? clamp(pos / len, 0, 1) : 0, this.palette.accentVivid, this.palette.track);
        });
        barBox.add_child(this._infoProg);
        box.add_child(barBox);
        this._infoBar = barBox;
    }

    private mediaPosition(): number {
        const p = (this._media['position_us'] as number | null) ?? 0;
        if (this._media['status'] === 'Playing') {
            return Math.min(p + (Date.now() - this._mediaStamp) * 1000, (this._media['length_us'] as number | null) ?? Number.MAX_SAFE_INTEGER);
        }
        return p;
    }

    private syncInfoBarTimer(): void {
        const want = !!this._infoBar?.visible && this._media['status'] === 'Playing' && !this._covered;
        if (want && !this._infoProgTimer) {
            this._infoProgTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._infoProg?.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!want && this._infoProgTimer) {
            GLib.source_remove(this._infoProgTimer);
            this._infoProgTimer = 0;
        }
    }

    /** Soft designs are rasterised at half/third density and scaled up when painted. */
    private get ratio(): number {
        if (this._name === 'aurora') return 3;
        return this._name === 'silk' ? 2 : 1;
    }

    private makeArea(expand: boolean): St.DrawingArea {
        const area = this.canvas(-1, (cr, w, h) => this.drawFrame(cr, w, h), expand);
        area.y_expand = expand;
        area.connect('notify::allocation', () => this.onAreaSize(area));
        return area;
    }

    private onAreaSize(actor: St.Widget): void {
        const box = actor.get_allocation_box();
        const w = Math.round(box.x2 - box.x1);
        const h = Math.round(box.y2 - box.y1);
        if (w > 8 && h > 8 && (Math.abs(w - this._canvasW) > 3 || Math.abs(h - this._canvasH) > 3)) {
            this._canvasW = w;
            this._canvasH = h;
            this.updateBands();
        }
        this.positionCover();
    }

    protected buildDetail(box: St.BoxLayout): void {
        this._nowPlaying = new NowPlaying(this.ctx, () => this.palette);
        box.add_child(this._nowPlaying.box);
    }

    // ------------------------------------------------------------ data

    override start(): void {
        super.start();
        this.startWatchdog();
        this.applyColorMode();
        if (this.nowPlayingOn()) {
            void this.ctx.client.getMedia().then(s => {
                if (!this.isDestroyed) this.onMedia(s);
            }).catch(() => undefined);
        }
        this.updateBands();
    }

    private startWatchdog(): void {
        if (this._watchdog) return;
        this._watchdog = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            this.watchdog();
            return GLib.SOURCE_CONTINUE;
        });
    }

    private stopWatchdog(): void {
        if (this._watchdog) {
            GLib.source_remove(this._watchdog);
            this._watchdog = 0;
        }
    }

    /** The "now playing" switch in Settings changed: follow it without rebuilding the widget. */
    mediaSettingChanged(): void {
        this.updateSubscription();
        if (this.nowPlayingOn()) {
            void this.ctx.client.getMedia().then(s => {
                if (!this.isDestroyed) this.onMedia(s);
            }).catch(() => undefined);
        } else if (this._infoBar) {
            this._infoBar.visible = false;
            this.syncInfoBarTimer();
        }
    }

    private updateBands(): void {
        const spec = this.audioSpec();
        const key = `${spec.bands}|${spec.mode}|${spec.stereo}|${spec.fps}|${this.rotationDeg}|${spec.source}|${spec.gain}|${spec.fmin}|${spec.fmax}`;
        if (key !== this._bandsKey) {
            this._bandsKey = key;
            this.updateSubscription();
            this.restartLoopIfNeeded();
        }
    }

    setOnBattery(b: boolean): void {
        if (b !== this._onBattery) {
            this._onBattery = b;
            this._bandsKey = '';
            this.updateBands();
        }
    }

    setCovered(c: boolean): void {
        if (c === this._covered) return;
        this._covered = c;
        if (c) this.stopLoop();
        else if (this._input.active || this._input.idleMix < 1) this.startLoop();
        this.syncInfoBarTimer();
    }

    onSnapshot(_d: Json): void {
        // audio only
    }

    onSpectrum(id: string, f: SpectrumFrame): void {
        if (!this.sub || this.sub.remoteId !== id) return;
        const lv: Levels = f.levels;
        const now = Date.now();
        const inp = this._input;
        const isWave = (lv.mode ?? 0) > 0.5;
        const n = Math.min(f.bands.length, 256);
        const nr = Math.min(f.right.length, 256);
        if (isWave) {
            inp.waveLen = n;
            for (let i = 0; i < n; i++) inp.wave[i] = ((f.bands[i] ?? 128) - 128) / 127;
            if (nr > 0) {
                for (let i = 0; i < nr; i++) inp.waveRight[i] = ((f.right[i] ?? 128) - 128) / 127;
            } else {
                inp.waveRight.set(inp.wave.subarray(0, n));
            }
        } else {
            for (let i = 0; i < n; i++) inp.bands[i] = (f.bands[i] ?? 0) / 255;
            for (let i = 0; i < nr; i++) inp.right[i] = (f.right[i] ?? 0) / 255;
            if (nr === 0) inp.right.set(inp.bands);
        }
        inp.bass = lv.bass;
        inp.lowMid = lv.lowMid;
        inp.highMid = lv.highMid;
        inp.treble = lv.treble;
        inp.rms = lv.rms;
        inp.peak = lv.peak ?? lv.rms;
        inp.beat = lv.beat;
        const silent = lv.silent > 0.5 || lv.idle > 0.5;
        if (!silent) {
            this._lastSoundAt = now;
            inp.active = true;
            inp.idleMix = 0;
            if (!this._covered) this.startLoop();
        } else if (lv.idle > 0.5) {
            this._lastSoundAt = 0;
        }
    }

    onMedia(s: Json): void {
        if (!this.nowPlayingOn()) return;
        this._media = s;
        this._mediaStamp = Date.now();
        this._input.paused = !!s['present'] && s['status'] !== 'Playing';
        const present = !!s['present'];
        const title = present ? String(s['title'] || s['identity'] || this.ctx._('Unknown title')) : this.ctx._('Nothing playing');
        const artist = present ? String(s['artist'] ?? '') : '';
        if (this._mediaTitle) this._mediaTitle.text = title;
        if (this._mediaArtist) this._mediaArtist.text = artist;
        if (this._infoBar && this._infoTitle && this._infoMeta) {
            this._infoBar.visible = present && this.ctx.prefs.bool('media-enabled');
            this._infoTitle.text = title;
            const album = present ? String(s['album'] ?? '') : '';
            const status = s['status'] === 'Paused' ? ` · ${this.ctx._('Paused')}` : '';
            this._infoMeta.text = [artist, album].filter(Boolean).join(' — ') + status;
            this._infoProg?.queue_repaint();
            this.syncInfoBarTimer();
        }
        this._controlsUpdate?.(s);
        this._nowPlaying?.update(s);
        this._nowPlaying?.setActive(this.expanded && s['status'] === 'Playing');
        const art = (s['art_path'] as string | null | undefined) ?? '';
        if (art !== this._artPath) {
            this._artPath = art;
            void this.loadAlbum(art);
        }
        this.styleCover();
        if (this._input.paused && !this._running && !this._covered) this.startLoop();
    }

    private async loadAlbum(path: string): Promise<void> {
        if (!path) {
            this._colors = Object.assign(new ColorSource(), {mode: this._colors.mode});
            this.applyColorMode();
            this._area?.queue_repaint();
            return;
        }
        const pb = await decodeScaled(path, 32, 32, this._artCancel);
        if (this.isDestroyed || !pb || this._artPath !== path) return;
        const cols = medianCut(rgbBytes(pb), 3);
        if (cols.length) {
            this._colors.setAlbum(cols);
            this.startLoopIfNeeded();
        }
    }

    private styleCover(): void {
        const art = this._artPath;
        const artUri = art ? Gio.File.new_for_path(art).get_uri().replace(/"/g, '%22') : '';
        if (this._infoThumb) {
            if (artUri) {
                this._infoThumb.set_style(`border-radius: 6px; background-image: url("${artUri}"); background-size: cover;`);
                this._infoThumb.destroy_all_children();
            } else {
                const a = this.palette.accentVivid;
                this._infoThumb.set_style(`border-radius: 6px; background-color: rgba(${Math.round(a.r * 255)},${Math.round(a.g * 255)},${Math.round(a.b * 255)},0.35);`);
                if (this._infoThumb.get_n_children() === 0) {
                    this._infoThumb.set_layout_manager(new Clutter.BinLayout());
                    this._infoThumb.add_child(new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 13, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true}));
                }
            }
        }
        const c = this._cover;
        if (!c) return;
        if (artUri) {
            c.set_style(`border-radius: 999px; background-image: url("${artUri}"); background-size: cover;`);
            c.destroy_all_children();
        } else {
            const a = this.palette.accentVivid;
            c.set_style(`border-radius: 999px; background-color: rgb(${Math.round(a.r * 255)},${Math.round(a.g * 255)},${Math.round(a.b * 255)});`);
            if (c.get_n_children() === 0) {
                c.set_layout_manager(new Clutter.BinLayout());
                c.add_child(new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 28, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true, style: 'color: white;'}));
            }
        }
        c.opacity = this._input.paused || this._input.idleMix > 0.5 ? 184 : 255;
    }

    private positionCover(): void {
        const c = this._cover;
        if (!c) return;
        const g = Halo.geometry(this._canvasW, this._canvasH);
        const r = g.coverRadius;
        c.set_size(r * 2, r * 2);
        c.set_position(g.cx - r, g.cy - r);
        c.set_pivot_point(0.5, 0.5);
    }

    private applyColorMode(): void {
        this._colors.mode = this.colorMode;
        this._colors.palette = this.palette;
    }

    // ------------------------------------------------------------ frame loop

    private startLoopIfNeeded(): void {
        if (!this._running && !this._covered) this.startLoop();
        else this._area?.queue_repaint();
    }

    private startLoop(): void {
        if (this._running || this._covered) return;
        this._running = true;
        this._lastDraw = 0;
        this._lastFrameAt = GLib.get_monotonic_time() / 1000;
        this._loopFps = this.fps;
        if (this._loopFps >= 60) {
            this._loopMode = 'timeline';
            this._timeline ??= this.makeTimeline();
            this._timeline.start();
        } else {
            this._loopMode = 'timer';
            this._loopTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(1000 / this._loopFps), () => {
                this.onFrame(GLib.get_monotonic_time() / 1000);
                return this._running ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
            });
        }
    }

    private makeTimeline(): Clutter.Timeline {
        const tl = new Clutter.Timeline({actor: this.actor, duration: 1_000_000, repeat_count: -1});
        tl.connect('new-frame', (_t, ms: number) => this.onFrame(ms));
        return tl;
    }

    private stopLoop(): void {
        this._running = false;
        this._timeline?.stop();
        if (this._loopTimer) {
            GLib.source_remove(this._loopTimer);
            this._loopTimer = 0;
        }
        this._loopMode = null;
        this._loopFps = 0;
    }

    private restartLoopIfNeeded(): void {
        if (!this._running) return;
        const fps = this.fps;
        const want = fps >= 60 ? 'timeline' : 'timer';
        if (want !== this._loopMode || (want === 'timer' && fps !== this._loopFps)) {
            this.stopLoop();
            this.startLoop();
        }
    }

    private watchdog(): void {
        if (!this.sub || !this._running || this._covered) return;
        if (GLib.get_monotonic_time() / 1000 - this._lastFrameAt > 1500) {
            console.warn('Deskpulse: the visualizer stopped drawing; restarting its frame loop');
            this.stopLoop();
            this.startLoop();
        }
    }

    private onFrame(ms: number): void {
        this._lastFrameAt = GLib.get_monotonic_time() / 1000;
        try {
            this.frame(ms);
        } catch (e) {
            if (this._frameErrors++ % 200 === 0) console.error(`Deskpulse visualizer frame failed: ${e instanceof Error ? e.stack : e}`);
        }
    }

    private frame(ms: number): void {
        const now = ms / 1000;
        const minGap = this._loopMode === 'timeline' ? 1 / this.fps - 0.002 : 0;
        if (minGap && this._lastDraw && now - this._lastDraw < minGap && now >= this._lastDraw) return;
        const dt = this._lastDraw ? clamp(now - this._lastDraw, 0.001, 0.1) : 0.016;
        this._lastDraw = now;
        this._clock += dt;
        const inp = this._input;
        const wall = Date.now();
        const silentFor = wall - this._lastSoundAt;
        const wantIdle = this._lastSoundAt === 0 || silentFor > 2000 || (inp.paused && silentFor > 400);
        if (wantIdle) {
            inp.idleMix = Math.min(1, inp.idleMix + dt / 0.6);
            inp.active = inp.idleMix < 1;
        }
        inp.beat = this._limiter.update(this._clock, dt, inp.beat);
        this._colors.advance(dt);
        this._colors.palette = this.palette;
        const env = this.env();
        this._design.update(dt, inp, env);
        if (this._design instanceof Halo) {
            this._design.baseAngle = (this.rotationDeg * Math.PI) / 180;
            this._bass = this._design.breath;
            const c = this._cover;
            if (c) {
                const s = 1 + 0.07 * this._bass;
                c.set_scale(s, s);
                c.opacity = inp.paused || inp.idleMix > 0.5 ? 184 : 255;
            }
        }
        this._area.queue_repaint();
        if (inp.idleMix >= 1 && !this._design.animating(inp) && !this._colors.hasAlbumFading()) {
            this._area.queue_repaint();
            this.stopLoop();
        }
    }

    private env(): VizEnv {
        return {
            palette: this.palette,
            frosted: this.ctx.theme.frosted && !this.isEdgeStrip,
            animations: this.ctx.theme.animationsEnabled,
            colors: this._colors,
            timeScale: clamp(this.optNum('smooth', 1), 0.6, 1.6),
            time: this._clock,
        };
    }

    private drawFrame(cr: Ctx, w: number, h: number): void {
        const t0 = GLib.get_monotonic_time();
        this.drawFrameInner(cr, w, h);
        const ms = (GLib.get_monotonic_time() - t0) / 1000;
        this._drawMsEma = this._drawMsEma === 0 ? ms : this._drawMsEma * 0.95 + ms * 0.05;
        if (!this._guardCap && this._drawMsEma > 5) {
            this._guardCap = true;
            this._bandsKey = '';
            if (!this._guardIdle) {
                this._guardIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._guardIdle = 0;
                    this.updateBands();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    private drawDesignRotated(cr: Ctx, w: number, h: number): void {
        if (this._name === 'halo') {
            this._design.draw(cr, w, h, this.env(), this._input);
            return;
        }
        const rb = rotatedBox(w, h, this.rotationDeg);
        if (rb.deg === 0) {
            this._design.draw(cr, w, h, this.env(), this._input);
            return;
        }
        cr.save();
        cr.translate(w / 2, h / 2);
        cr.rotate(rb.rad);
        if (rb.scale < 0.999) cr.scale(rb.scale, rb.scale);
        cr.translate(-rb.drawW / 2, -rb.drawH / 2);
        this._design.draw(cr, rb.drawW, rb.drawH, this.env(), this._input);
        cr.restore();
    }

    private drawFrameInner(cr: Ctx, w: number, h: number): void {
        this._colors.palette = this.palette;
        this._colors.mode = this.colorMode;
        const r = this.ratio;
        if (r === 1) {
            this.drawDesignRotated(cr, w, h);
            return;
        }
        const sw = Math.max(2, Math.ceil(w / r));
        const sh = Math.max(2, Math.ceil(h / r));
        if (!this._small || this._small.getWidth() !== sw || this._small.getHeight() !== sh) {
            this._smallCtx?.$dispose();
            this._small?.finish();
            this._small = new Cairo.ImageSurface(Cairo.Format.ARGB32, sw, sh);
            this._smallCtx = new Cairo.Context(this._small);
        }
        const sc = this._smallCtx as Cairo.Context;
        sc.save();
        sc.setOperator(Cairo.Operator.CLEAR);
        sc.paint();
        sc.restore();
        sc.save();
        sc.scale(1 / r, 1 / r);
        this.drawDesignRotated(sc, sw * r, sh * r);
        sc.restore();
        cr.save();
        cr.scale(r, r);
        cr.setSourceSurface(this._small, 0, 0);
        cr.paint();
        cr.restore();
    }

    // ------------------------------------------------------------ misc

    protected override onExpandedChanged(): void {
        const exp = this.expanded;
        this._area.y_expand = !exp;
        if (exp && !this._haloBox) this._area.height = this._name === 'aurora' ? 140 : 150;
        else if (!this._haloBox) this._area.height = -1;
        this._nowPlaying?.setActive(exp && this._media['status'] === 'Playing');
        if (exp) this._nowPlaying?.update(this._media);
        this._bandsKey = '';
        this.updateBands();
    }

    override onOptionsChanged(): void {
        this.applyColorMode();
        this._bandsKey = '';
        this.updateBands();
        this.startLoopIfNeeded();
    }

    protected override refreshAll(): void {
        this.applyColorMode();
        this.styleCover();
        this.positionCover();
        this._area?.queue_repaint();
        this._infoProg?.queue_repaint();
    }

    override pause(): void {
        this.stopWatchdog();
        this.stopLoop();
        if (this._infoProgTimer) {
            GLib.source_remove(this._infoProgTimer);
            this._infoProgTimer = 0;
        }
        super.pause();
    }

    override resume(): void {
        this.startWatchdog();
        this.syncInfoBarTimer();
        super.resume();
    }

    override destroy(): void {
        this._artCancel.cancel();
        this.stopWatchdog();
        if (this._guardIdle) {
            GLib.source_remove(this._guardIdle);
            this._guardIdle = 0;
        }
        if (this._infoProgTimer) {
            GLib.source_remove(this._infoProgTimer);
            this._infoProgTimer = 0;
        }
        this.stopLoop();
        this._smallCtx?.$dispose();
        this._smallCtx = null;
        this._small?.finish();
        this._small = null;
        this._timeline?.run_dispose();
        this._timeline = null;
        this._nowPlaying?.destroy();
        super.destroy();
    }
}
