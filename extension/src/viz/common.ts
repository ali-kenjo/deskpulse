/** Shared pieces of the four visualizer designs: smoothing, colour sources, input frame. */
import type {Ctx} from '../draw.js';
import {darken, hsl, lighten, mix, rotateHue, type Color} from '../theme/tokens.js';
import type {Palette} from '../theme/theme.js';

export type ColorMode = 'accent' | 'spectrum' | 'album';

export interface VizInput {
    /** target band values 0..1 (left channel when stereo) */
    bands: Float32Array;
    right: Float32Array;
    /** target time-domain PCM samples -1..1 (zero-crossing stabilized; left channel when stereo) */
    wave: Float32Array;
    waveRight: Float32Array;
    /** number of valid samples currently in `wave` */
    waveLen: number;
    bass: number;
    lowMid: number;
    highMid: number;
    treble: number;
    rms: number;
    peak: number;
    /** 0..1 beat strength (already limited so it never flashes more than 3×/s) */
    beat: number;
    /** 0 = playing … 1 = fully in the idle pose */
    idleMix: number;
    /** true while sound is flowing */
    active: boolean;
    paused: boolean;
}

export interface VizEnv {
    palette: Palette;
    frosted: boolean;
    animations: boolean;
    colors: ColorSource;
    /** Snappy ↔ Smooth multiplier (0.6 … 1.6) applied to every timing */
    timeScale: number;
    time: number;
}

/** Frame-rate independent exponential smoothing with separate attack and release times (seconds). */
export function smooth(cur: number, target: number, dt: number, attack: number, release: number, scale: number): number {
    const tau = Math.max(0.001, (target > cur ? attack : release) * scale);
    return target + (cur - target) * Math.exp(-dt / tau);
}

export function smoothArray(cur: Float32Array, target: Float32Array, dt: number, attack: number, release: number, scale: number): void {
    const n = Math.min(cur.length, target.length);
    for (let i = 0; i < n; i++) cur[i] = smooth(cur[i] ?? 0, target[i] ?? 0, dt, attack, release, scale);
}

export interface Design {
    /** Number of bands the design wants from the daemon for a given drawing size. */
    bandCount(w: number, h: number): number;
    update(dt: number, input: VizInput, env: VizEnv): void;
    draw(cr: Ctx, w: number, h: number, env: VizEnv, input: VizInput): void;
    /** True while something still moves (so the frame loop must keep running). */
    animating(input: VizInput): boolean;
}

/** Colour along the spectrum position t (0 = bass … 1 = treble). */
export class ColorSource {
    mode: ColorMode = 'accent';
    private _album: Color[] = [];
    private _albumFrom: Color[] = [];
    private _fade = 1;
    palette!: Palette;

    setAlbum(colors: Color[]): void {
        this._albumFrom = this.currentAlbum();
        this._album = colors;
        this._fade = 0;
    }

    hasAlbum(): boolean {
        return this._album.length > 0;
    }

    hasAlbumFading(): boolean {
        return this._fade < 1;
    }

    advance(dt: number): void {
        if (this._fade < 1) this._fade = Math.min(1, this._fade + dt / 0.6);
    }

    private currentAlbum(): Color[] {
        if (this._albumFrom.length === 0 || this._fade >= 1) return this._album;
        const n = Math.max(this._album.length, this._albumFrom.length);
        const out: Color[] = [];
        for (let i = 0; i < n; i++) {
            const a = this._albumFrom[i % this._albumFrom.length] as Color;
            const b = this._album[i % this._album.length] as Color;
            out.push(mix(a, b, this._fade));
        }
        return out;
    }

    /** Colour at spectrum position t, with the light-mode "deeper shade" applied. */
    at(t: number): Color {
        const p = this.palette;
        let c: Color;
        let mode = this.mode;
        if (mode === 'album' && this._album.length === 0) mode = 'accent';
        if (mode === 'spectrum') {
            c = hsl(12 + 205 * t, 0.82, p.dark ? 0.62 : 0.5);
        } else if (mode === 'album') {
            const cols = this.currentAlbum();
            const f = t * (cols.length - 1);
            const i = Math.min(cols.length - 2, Math.floor(f));
            c = cols.length === 1 ? (cols[0] as Color) : mix(cols[Math.max(0, i)] as Color, cols[Math.max(0, i) + 1] as Color, f - Math.max(0, i));
        } else {
            c = rotateHue(p.accentVivid, (t - 0.5) * 26);
        }
        if (!p.dark && mode !== 'accent') c = darken(c, 0.18);
        return c;
    }

    tip(c: Color, beat: number): Color {
        return lighten(c, 0.28 + 0.15 * Math.min(1, beat));
    }
}

/** Beat limiter: strength is used for brightness only, at most 3 accents per second. */
export class BeatLimiter {
    private _times: number[] = [];
    private _env = 0;

    update(now: number, dt: number, beat: number): number {
        if (beat > 0.35 && this._env < 0.2) {
            this._times = this._times.filter(t => now - t < 1);
            if (this._times.length < 3) {
                this._times.push(now);
                this._env = Math.min(1, beat);
            }
        }
        this._env *= Math.exp(-dt / 0.12);
        return this._env;
    }
}

/** Median-cut palette (up to 3 colours, sorted dark to light) from RGB bytes. */
export function medianCut(rgb: Uint8Array, count = 3): Color[] {
    const px: Array<[number, number, number]> = [];
    for (let i = 0; i + 2 < rgb.length; i += 3) px.push([rgb[i] ?? 0, rgb[i + 1] ?? 0, rgb[i + 2] ?? 0]);
    if (px.length === 0) return [];
    const buckets: Array<Array<[number, number, number]>> = [px];
    while (buckets.length < 8) {
        let bi = 0;
        let best = -1;
        let ch = 0;
        buckets.forEach((b, i) => {
            for (let c = 0; c < 3; c++) {
                let lo = 255;
                let hi = 0;
                for (const p of b) {
                    lo = Math.min(lo, p[c] ?? 0);
                    hi = Math.max(hi, p[c] ?? 0);
                }
                if (hi - lo > best && b.length > 1) {
                    best = hi - lo;
                    bi = i;
                    ch = c;
                }
            }
        });
        if (best < 0) break;
        const b = buckets[bi] as Array<[number, number, number]>;
        b.sort((x, y) => (x[ch] ?? 0) - (y[ch] ?? 0));
        const mid = Math.floor(b.length / 2);
        buckets.splice(bi, 1, b.slice(0, mid), b.slice(mid));
    }
    const avg = buckets
        .filter(b => b.length > 0)
        .map(b => {
            const s = b.reduce((a, p) => [a[0]! + p[0], a[1]! + p[1], a[2]! + p[2]], [0, 0, 0]);
            const n = b.length;
            const c: Color = {r: (s[0] ?? 0) / n / 255, g: (s[1] ?? 0) / n / 255, b: (s[2] ?? 0) / n / 255, a: 1};
            const mx = Math.max(c.r, c.g, c.b);
            const mn = Math.min(c.r, c.g, c.b);
            const light = (mx + mn) / 2;
            const sat = mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * light - 1));
            // Prefer vivid colours that are neither near-black nor near-white.
            const score = (0.25 + sat) * (1 - Math.abs(light - 0.5)) * Math.sqrt(n);
            return {c, score, light};
        })
        .sort((a, b) => b.score - a.score);
    const picked: typeof avg = [];
    for (const a of avg) {
        const far = picked.every(p => Math.hypot(p.c.r - a.c.r, p.c.g - a.c.g, p.c.b - a.c.b) > 0.18);
        if (far) picked.push(a);
        if (picked.length === count) break;
    }
    picked.sort((a, b) => a.light - b.light);
    return picked.map(p => p.c);
}
