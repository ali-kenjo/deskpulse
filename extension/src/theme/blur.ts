/**
 * Static Frosted Glass backdrop.
 *
 * The wallpaper is decoded once (asynchronously, at quarter resolution), the part under each
 * widget is blurred and tinted in a tiny pixel buffer, and the result becomes the card's
 * `background-image`. Nothing is blurred per frame. The blur is redone only when the wallpaper,
 * colour scheme, monitor layout or a widget's size or position changes.
 */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import type {Prefs, Rect} from '../settings.js';
import type {MonitorInfo} from '../shellCompat.js';
import {DIR_NAME} from '../constants.js';
import type {ThemeManager} from './theme.js';
import {hexToColor} from './tokens.js';

const STEP = 4; // reduced-resolution divisor

interface Base {
    key: string;
    data: Uint8Array; // RGB
    w: number;
    h: number;
}

export interface BlurResult {
    uri: string;
    /** average relative luminance (0..1) of the card background */
    luminance: number;
}

function luma(r: number, g: number, b: number): number {
    const f = (v: number) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Separable box blur, `passes` times, on an RGB buffer. */
export function boxBlurRgb(src: Uint8Array, w: number, h: number, radius: number, passes = 3): Uint8Array {
    if (radius < 1) return src;
    const a: Uint8Array = new Uint8Array(src);
    const b: Uint8Array = new Uint8Array(src.length);
    const win = radius * 2 + 1;
    for (let p = 0; p < passes; p++) {
        // horizontal a -> b
        for (let y = 0; y < h; y++) {
            for (let c = 0; c < 3; c++) {
                let sum = 0;
                const row = y * w * 3 + c;
                for (let i = -radius; i <= radius; i++) sum += a[row + Math.min(w - 1, Math.max(0, i)) * 3] ?? 0;
                for (let x = 0; x < w; x++) {
                    b[row + x * 3] = Math.round(sum / win);
                    const add = Math.min(w - 1, x + radius + 1);
                    const sub = Math.max(0, x - radius);
                    sum += (a[row + add * 3] ?? 0) - (a[row + sub * 3] ?? 0);
                }
            }
        }
        // vertical b -> a
        for (let x = 0; x < w; x++) {
            for (let c = 0; c < 3; c++) {
                let sum = 0;
                const col = x * 3 + c;
                for (let i = -radius; i <= radius; i++) sum += b[col + Math.min(h - 1, Math.max(0, i)) * w * 3] ?? 0;
                for (let y = 0; y < h; y++) {
                    a[col + y * w * 3] = Math.round(sum / win);
                    const add = Math.min(h - 1, y + radius + 1);
                    const sub = Math.max(0, y - radius);
                    sum += (b[col + add * w * 3] ?? 0) - (b[col + sub * w * 3] ?? 0);
                }
            }
        }
    }
    return a;
}

export class BlurService {
    private readonly _theme: ThemeManager;
    private readonly _prefs: Prefs;
    private _bases = new Map<string, Promise<Base | null>>();
    private _rev = 0;
    private readonly _dir: string;
    private _cancel = new Gio.Cancellable();

    constructor(theme: ThemeManager, prefs: Prefs) {
        this._theme = theme;
        this._prefs = prefs;
        this._dir = GLib.build_filenamev([GLib.get_user_cache_dir(), DIR_NAME, 'blur']);
        GLib.mkdir_with_parents(this._dir, 0o755);
        this._cleanOld();
    }

    /** Wallpaper, scheme or monitors changed: forget decoded backdrops. */
    invalidate(): void {
        this._bases.clear();
    }

    destroy(): void {
        this._cancel.cancel();
        this._bases.clear();
    }

    private _cleanOld(): void {
        try {
            const dir = Gio.File.new_for_path(this._dir);
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info: Gio.FileInfo | null;
            while ((info = en.next_file(null)) !== null) dir.get_child(info.get_name()).delete(null);
        } catch {
            // an empty or missing cache directory is fine
        }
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

    private async _loadBase(key: string, mon: MonitorInfo, uri: string, options: string): Promise<Base | null> {
        const mw = Math.max(8, Math.ceil(mon.geometry.width / STEP));
        const mh = Math.max(8, Math.ceil(mon.geometry.height / STEP));
        const fill = hexToColor(this._theme.wallpaperColor) ?? {r: 0.2, g: 0.2, b: 0.25, a: 1};
        const out = new Uint8Array(mw * mh * 3);
        for (let i = 0; i < mw * mh; i++) {
            out[i * 3] = Math.round(fill.r * 255);
            out[i * 3 + 1] = Math.round(fill.g * 255);
            out[i * 3 + 2] = Math.round(fill.b * 255);
        }
        const file = uri.startsWith('file://') ? Gio.File.new_for_uri(uri) : null;
        const path = file?.get_path();
        if (path && options !== 'none') {
            const info = GdkPixbuf.Pixbuf.get_file_info(path);
            const iw = info[1];
            const ih = info[2];
            if (iw > 0 && ih > 0) {
                let tw: number;
                let th: number;
                if (options === 'centered' || options === 'wallpaper') {
                    tw = Math.max(1, Math.round(iw / STEP));
                    th = Math.max(1, Math.round(ih / STEP));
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
                const pb = await this._decode(file as Gio.File, tw, th);
                if (pb) this._compose(out, mw, mh, pb, options);
            }
        }
        return {key, data: out, w: mw, h: mh};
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
        const nc = pb.get_n_channels();
        const rs = pb.get_rowstride();
        const px = pb.get_pixels();
        const ox = options === 'scaled' || options === 'centered' ? Math.round((mw - iw) / 2) : Math.round((mw - iw) / 2);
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
     * Returns null when blur is unavailable (the card then uses a plain translucent tint).
     */
    async render(id: string, mon: MonitorInfo, rect: Rect): Promise<BlurResult | null> {
        const base = await this._baseFor(mon);
        if (!base) return null;
        const surface = this._theme.surface();
        const strength = this._prefs.int('blur-strength') / 100;
        const radius = Math.round(strength * 6); // in reduced pixels (≈ 24 logical px at 100 %)
        const margin = radius * 3 + 2;
        const x0 = Math.max(0, Math.floor(rect.x / STEP) - margin);
        const y0 = Math.max(0, Math.floor(rect.y / STEP) - margin);
        const x1 = Math.min(base.w, Math.ceil((rect.x + rect.width) / STEP) + margin);
        const y1 = Math.min(base.h, Math.ceil((rect.y + rect.height) / STEP) + margin);
        const rw = x1 - x0;
        const rh = y1 - y0;
        if (rw < 2 || rh < 2) return null;
        let region: Uint8Array = new Uint8Array(rw * rh * 3);
        for (let y = 0; y < rh; y++) {
            const so = ((y0 + y) * base.w + x0) * 3;
            region.set(base.data.subarray(so, so + rw * 3), y * rw * 3);
        }
        region = boxBlurRgb(region, rw, rh, radius);

        // Crop to the widget rectangle, boost saturation a little and blend the tint.
        const cx = Math.max(0, Math.floor(rect.x / STEP) - x0);
        const cy = Math.max(0, Math.floor(rect.y / STEP) - y0);
        const cw = Math.max(2, Math.min(rw - cx, Math.ceil(rect.width / STEP)));
        const ch = Math.max(2, Math.min(rh - cy, Math.ceil(rect.height / STEP)));
        const out = new Uint8Array(cw * ch * 3);
        const t = surface.tint;
        const a = surface.tintAlpha;
        let lumSum = 0;
        for (let y = 0; y < ch; y++) {
            for (let x = 0; x < cw; x++) {
                const si = ((cy + y) * rw + (cx + x)) * 3;
                let r = region[si] ?? 0;
                let g = region[si + 1] ?? 0;
                let b = region[si + 2] ?? 0;
                const m = (r + g + b) / 3;
                r = Math.min(255, Math.max(0, m + (r - m) * 1.18));
                g = Math.min(255, Math.max(0, m + (g - m) * 1.18));
                b = Math.min(255, Math.max(0, m + (b - m) * 1.18));
                r = r * (1 - a) + t.r * 255 * a;
                g = g * (1 - a) + t.g * 255 * a;
                b = b * (1 - a) + t.b * 255 * a;
                const di = (y * cw + x) * 3;
                out[di] = r;
                out[di + 1] = g;
                out[di + 2] = b;
                lumSum += luma(r, g, b);
            }
        }
        const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(GLib.Bytes.new(out), GdkPixbuf.Colorspace.RGB, false, 8, cw, ch, cw * 3);
        const [ok, buf] = pixbuf.save_to_bufferv('png', [], []);
        if (!ok) return null;
        const file = Gio.File.new_for_path(GLib.build_filenamev([this._dir, `${id}-${++this._rev}.png`]));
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
        // Remove superseded revisions of this widget.
        void this._prune(id, file.get_basename() ?? '');
        return {uri: file.get_uri(), luminance: lumSum / (cw * ch)};
    }

    private async _prune(id: string, keep: string): Promise<void> {
        try {
            const dir = Gio.File.new_for_path(this._dir);
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info: Gio.FileInfo | null;
            while ((info = en.next_file(null)) !== null) {
                const n = info.get_name();
                if (n.startsWith(`${id}-`) && n !== keep) dir.get_child(n).delete_async(GLib.PRIORITY_LOW, null, null);
            }
        } catch {
            // best effort
        }
    }
}
