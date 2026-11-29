/**
 * Static Frosted Glass backdrop & wallpaper luminance sampler.
 *
 * The wallpaper is decoded once off the main thread, the part under each widget is box-blurred,
 * gently tinted, and written as an RGBA PNG whose alpha follows blur/tint strength so low-blur
 * cards smoothly reveal the live wallpaper underneath. When blur strength is 0, no PNG is
 * written at all: cards use pure CSS transparency while still sampling the wallpaper luminance
 * underneath so text stays readable on any background.
 */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import type {Prefs, Rect} from '../settings.js';
import type {MonitorInfo} from '../shellCompat.js';
import {DIR_NAME} from '../constants.js';
import type {SurfaceOverrides, ThemeManager} from './theme.js';
import {hexToColor} from './tokens.js';
import {boxBlurRgb, luma} from './blurMath.js';

export {boxBlurRgb};

interface Base {
    key: string;
    data: Uint8Array; // RGB
    w: number;
    h: number;
    step: number;
}

export interface BlurResult {
    /** Empty string when blur is 0 % (use pure CSS transparency); otherwise file:// URI to RGBA PNG. */
    uri: string;
    /** average relative luminance (0..1) of the card background */
    luminance: number;
}

export class BlurService {
    private readonly _theme: ThemeManager;
    private readonly _prefs: Prefs;
    private _bases = new Map<string, Promise<Base | null>>();
    private _rev = 0;
    private readonly _session = `${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffff).toString(36)}`;
    private readonly _dir: string;
    private _cancel = new Gio.Cancellable();

    constructor(theme: ThemeManager, prefs: Prefs) {
        this._theme = theme;
        this._prefs = prefs;
        this._dir = GLib.build_filenamev([GLib.get_user_cache_dir(), DIR_NAME, 'blur']);
        GLib.mkdir_with_parents(this._dir, 0o755);
        void this._cleanOld();
    }

    /** Wallpaper, scheme or monitors changed: forget decoded backdrops. */
    invalidate(): void {
        this._bases.clear();
    }

    destroy(): void {
        this._cancel.cancel();
        this._bases.clear();
    }

    private _deleteMatching(pred: (name: string) => boolean): Promise<void> {
        return new Promise(resolve => {
            const dir = Gio.File.new_for_path(this._dir);
            dir.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, this._cancel, (_d, res) => {
                try {
                    const en = dir.enumerate_children_finish(res);
                    const step = () => {
                        en.next_files_async(64, GLib.PRIORITY_LOW, this._cancel, (_e, r2) => {
                            try {
                                const list = en.next_files_finish(r2);
                                if (list.length === 0) {
                                    en.close_async(GLib.PRIORITY_LOW, null, null);
                                    resolve();
                                    return;
                                }
                                for (const info of list) {
                                    const n = info.get_name();
                                    if (pred(n)) dir.get_child(n).delete_async(GLib.PRIORITY_LOW, null, null);
                                }
                                step();
                            } catch {
                                resolve();
                            }
                        });
                    };
                    step();
                } catch {
                    resolve();
                }
            });
        });
    }

    private _cleanOld(): Promise<void> {
        // Never delete files written by this session (cleanOld runs asynchronously alongside initial renders).
        const prefix = `${this._session}-`;
        return this._deleteMatching(n => !n.startsWith(prefix));
    }

    private _baseFor(mon: MonitorInfo): Promise<Base | null> {
        const uri = this._theme.wallpaperUri;
        const opt = this._theme.wallpaperOptions;
        const key = `${mon.connector}|${mon.geometry.width}x${mon.geometry.height}|${uri}|${opt}|${this._theme.wallpaperColor}`;
        let p = this._bases.get(key);
        if (!p) {
            p = this._loadBase(key, mon, uri, opt).catch(() => null);
            this._bases.set(key, p);
        }
        return p;
    }

    /** Read image dimensions asynchronously using only the header bytes (no sync disk I/O). */
    private _probeDimensions(file: Gio.File): Promise<[number, number] | null> {
        return new Promise(resolve => {
            file.read_async(GLib.PRIORITY_LOW, this._cancel, (_f, res) => {
                let stream: Gio.FileInputStream;
                try {
                    stream = file.read_finish(res);
                } catch {
                    resolve(null);
                    return;
                }
                const loader = new GdkPixbuf.PixbufLoader();
                let dims: [number, number] | null = null;
                loader.connect('size-prepared', (_l, iw: number, ih: number) => {
                    if (iw > 0 && ih > 0) dims = [iw, ih];
                });
                const finish = () => {
                    try {
                        loader.close();
                    } catch {
                        // closing early after reading the header is expected
                    }
                    stream.close_async(GLib.PRIORITY_LOW, null, null);
                    resolve(dims);
                };
                const readMore = (chunks: number) => {
                    stream.read_bytes_async(32768, GLib.PRIORITY_LOW, this._cancel, (_s, r2) => {
                        try {
                            const bytes = stream.read_bytes_finish(r2);
                            if (!bytes || bytes.get_size() === 0) {
                                finish();
                                return;
                            }
                            loader.write_bytes(bytes);
                            if (dims || chunks >= 4) finish();
                            else readMore(chunks + 1);
                        } catch {
                            finish();
                        }
                    });
                };
                readMore(1);
            });
        });
    }

    private async _loadBase(key: string, mon: MonitorInfo, uri: string, options: string): Promise<Base | null> {
        // 2x downscale on <= 2000 px monitors for silky frosted glass; 3-4x on 4K to keep CPU/RAM low.
        const step = Math.max(2, Math.ceil(mon.geometry.width / 1000));
        const mw = Math.max(8, Math.ceil(mon.geometry.width / step));
        const mh = Math.max(8, Math.ceil(mon.geometry.height / step));
        const fill = hexToColor(this._theme.wallpaperColor) ?? {r: 0.2, g: 0.2, b: 0.25, a: 1};
        const out = new Uint8Array(mw * mh * 3);
        for (let i = 0; i < mw * mh; i++) {
            out[i * 3] = Math.round(fill.r * 255);
            out[i * 3 + 1] = Math.round(fill.g * 255);
            out[i * 3 + 2] = Math.round(fill.b * 255);
        }
        const file = uri.startsWith('file://') ? Gio.File.new_for_uri(uri) : null;
        if (file && options !== 'none') {
            const dims = await this._probeDimensions(file);
            if (dims) {
                const [iw, ih] = dims;
                let tw: number;
                let th: number;
                if (options === 'centered' || options === 'wallpaper') {
                    tw = Math.max(1, Math.round(iw / step));
                    th = Math.max(1, Math.round(ih / step));
                } else if (options === 'stretched') {
                    tw = mw;
                    th = mh;
                } else if (options === 'scaled') {
                    const s = Math.min(mw / iw, mh / ih);
                    tw = Math.max(1, Math.round(iw * s));
                    th = Math.max(1, Math.round(ih * s));
                } else {
                    const s = Math.max(mw / iw, mh / ih);
                    tw = Math.max(mw, Math.round(iw * s));
                    th = Math.max(mh, Math.round(ih * s));
                }
                const pb = await this._decode(file, tw, th);
                if (pb) this._compose(out, mw, mh, pb, options);
            }
        }
        return {key, data: out, w: mw, h: mh, step};
    }

    private _decode(file: Gio.File, w: number, h: number): Promise<GdkPixbuf.Pixbuf | null> {
        return new Promise(resolve => {
            file.read_async(GLib.PRIORITY_LOW, this._cancel, (_f, res) => {
                try {
                    const stream = file.read_finish(res);
                    GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, w, h, false, this._cancel, (_o, r2) => {
                        try {
                            resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(r2));
                        } catch {
                            resolve(null);
                        }
                        stream.close_async(GLib.PRIORITY_LOW, null, null);
                    });
                } catch {
                    resolve(null);
                }
            });
        });
    }

    /** Paste the decoded image into the monitor-sized buffer according to picture-options. */
    private _compose(out: Uint8Array, mw: number, mh: number, pb: GdkPixbuf.Pixbuf, options: string): void {
        const iw = pb.get_width();
        const ih = pb.get_height();
        if (iw <= 0 || ih <= 0) return;
        const nc = pb.get_n_channels();
        const rs = pb.get_rowstride();
        const px = pb.get_pixels();
        if (options === 'wallpaper') {
            for (let y = 0; y < mh; y++) {
                const sy = y % ih;
                for (let x = 0; x < mw; x++) {
                    const sx = x % iw;
                    const si = sy * rs + sx * nc;
                    const di = (y * mw + x) * 3;
                    out[di] = px[si] ?? 0;
                    out[di + 1] = px[si + 1] ?? 0;
                    out[di + 2] = px[si + 2] ?? 0;
                }
            }
            return;
        }
        const ox = Math.round((mw - iw) / 2);
        const oy = Math.round((mh - ih) / 2);
        for (let y = 0; y < mh; y++) {
            const sy = y - oy;
            if (sy < 0 || sy >= ih) continue;
            for (let x = 0; x < mw; x++) {
                const sx = x - ox;
                if (sx < 0 || sx >= iw) continue;
                const si = sy * rs + sx * nc;
                const di = (y * mw + x) * 3;
                out[di] = px[si] ?? 0;
                out[di + 1] = px[si + 1] ?? 0;
                out[di + 2] = px[si + 2] ?? 0;
            }
        }
    }

    /**
     * Render the backdrop for one widget. `rect` is in monitor-local logical pixels.
     * When blur is 0 %, skips PNG generation (`uri: ''`) while still returning the accurate
     * background luminance under the widget so text contrast adapts automatically.
     */
    async render(id: string, mon: MonitorInfo, rect: Rect, overrides?: SurfaceOverrides): Promise<BlurResult | null> {
        const base = await this._baseFor(mon);
        if (!base) return null;
        const step = base.step;
        const surface = this._theme.surface(overrides);
        const t = surface.tint;
        const a = surface.tintAlpha;

        if (!surface.useBlur) {
            const x0 = Math.max(0, Math.floor(rect.x / step));
            const y0 = Math.max(0, Math.floor(rect.y / step));
            const x1 = Math.min(base.w, Math.max(x0 + 1, Math.ceil((rect.x + rect.width) / step)));
            const y1 = Math.min(base.h, Math.max(y0 + 1, Math.ceil((rect.y + rect.height) / step)));
            let lumSum = 0;
            let cnt = 0;
            for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                    const si = (y * base.w + x) * 3;
                    const r = (base.data[si] ?? 0) * (1 - a) + t.r * 255 * a;
                    const g = (base.data[si + 1] ?? 0) * (1 - a) + t.g * 255 * a;
                    const b = (base.data[si + 2] ?? 0) * (1 - a) + t.b * 255 * a;
                    lumSum += luma(r, g, b);
                    cnt++;
                }
            }
            return {uri: '', luminance: cnt > 0 ? lumSum / cnt : 0.2};
        }

        const strength = this._prefs.int('blur-strength') / 100;
        const radius = Math.max(1, Math.round((strength * 24) / step));
        const margin = radius * 3 + 2;
        const x0 = Math.max(0, Math.floor(rect.x / step) - margin);
        const y0 = Math.max(0, Math.floor(rect.y / step) - margin);
        const x1 = Math.min(base.w, Math.ceil((rect.x + rect.width) / step) + margin);
        const y1 = Math.min(base.h, Math.ceil((rect.y + rect.height) / step) + margin);
        const rw = x1 - x0;
        const rh = y1 - y0;
        if (rw < 2 || rh < 2) return null;
        let region: Uint8Array = new Uint8Array(rw * rh * 3);
        for (let y = 0; y < rh; y++) {
            const so = ((y0 + y) * base.w + x0) * 3;
            region.set(base.data.subarray(so, so + rw * 3), y * rw * 3);
        }
        region = boxBlurRgb(region, rw, rh, radius);

        // Crop to the widget rectangle, gently boost vibrancy, apply tint and output true RGBA alpha.
        const cx = Math.max(0, Math.floor(rect.x / step) - x0);
        const cy = Math.max(0, Math.floor(rect.y / step) - y0);
        const cw = Math.max(2, Math.min(rw - cx, Math.ceil(rect.width / step)));
        const ch = Math.max(2, Math.min(rh - cy, Math.ceil(rect.height / step)));
        const out = new Uint8Array(cw * ch * 4);
        const alphaByte = Math.round(Math.min(1, Math.max(0, surface.blurAlpha)) * 255);
        let lumSum = 0;
        for (let y = 0; y < ch; y++) {
            for (let x = 0; x < cw; x++) {
                const si = ((cy + y) * rw + (cx + x)) * 3;
                let r = region[si] ?? 0;
                let g = region[si + 1] ?? 0;
                let b = region[si + 2] ?? 0;
                const m = (r + g + b) / 3;
                r = Math.min(255, Math.max(0, m + (r - m) * 1.12));
                g = Math.min(255, Math.max(0, m + (g - m) * 1.12));
                b = Math.min(255, Math.max(0, m + (b - m) * 1.12));
                r = r * (1 - a) + t.r * 255 * a;
                g = g * (1 - a) + t.g * 255 * a;
                b = b * (1 - a) + t.b * 255 * a;
                const di = (y * cw + x) * 4;
                out[di] = Math.round(r);
                out[di + 1] = Math.round(g);
                out[di + 2] = Math.round(b);
                out[di + 3] = alphaByte;
                lumSum += luma(r, g, b);
            }
        }
        const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(GLib.Bytes.new(out), GdkPixbuf.Colorspace.RGB, true, 8, cw, ch, cw * 4);
        const [ok, buf] = pixbuf.save_to_bufferv('png', [], []);
        if (!ok) return null;
        const file = Gio.File.new_for_path(GLib.build_filenamev([this._dir, `${this._session}-${id}-${++this._rev}.png`]));
        await new Promise<void>((resolve, reject) => {
            file.replace_contents_bytes_async(GLib.Bytes.new(buf), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, this._cancel, (_f, res) => {
                try {
                    file.replace_contents_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
        });
        void this._prune(id, file.get_basename() ?? '');
        return {uri: file.get_uri(), luminance: lumSum / (cw * ch)};
    }

    private _prune(id: string, keep: string): Promise<void> {
        const prefix = `${this._session}-${id}-`;
        return this._deleteMatching(n => n.startsWith(prefix) && n !== keep);
    }
}
