/** Halo: spokes (or a ring) around the album cover, kick ripples, slow rotation. */
import Cairo from 'cairo';
import {setColor, smoothPath, type Ctx} from '../draw.js';
import {clamp} from '../format.js';
import {smooth, type Design, type VizEnv, type VizInput} from './common.js';

export type HaloVariant = 'spokes' | 'ring';

export interface HaloGeometry {
    cx: number;
    cy: number;
    radius: number;
    coverRadius: number;
}

export class Halo implements Design {
    variant: HaloVariant = 'spokes';
    breath = 0;
    private _lvl = new Float32Array(64);
    private _slow = new Float32Array(64);
    private _rot = 0;
    private _ripples: number[] = [];
    private _prevBeat = 0;
    private _half = 24;
    private _time = 0;

    static geometry(w: number, h: number): HaloGeometry {
        const radius = Math.min(w, h) / 2 - 2;
        return {cx: w / 2, cy: h / 2, radius, coverRadius: radius * 0.42};
    }

    private spokeCount(w: number, h: number): number {
        const g = Halo.geometry(w, h);
        const r0 = g.coverRadius * 1.1 + 4;
        const mid = (r0 + g.radius) / 2;
        let n = clamp(Math.floor((2 * Math.PI * mid) / 8), 48, 120);
        if (n % 2) n++;
        return n;
    }

    bandCount(w: number, h: number): number {
        return this.spokeCount(w, h) / 2;
    }

    animating(input: VizInput): boolean {
        return input.idleMix < 1 || this._ripples.length > 0 || this._lvl.some(v => v > 0.003);
    }

    update(dt: number, input: VizInput, env: VizEnv): void {
        const half = this._half;
        for (let i = 0; i < half; i++) {
            const t = (input.bands[i] ?? 0) * (1 - input.idleMix);
            this._lvl[i] = smooth(this._lvl[i] ?? 0, t, dt, 0.03, 0.2, env.timeScale);
            this._slow[i] = smooth(this._slow[i] ?? 0, t, dt, 0.12, 0.8, env.timeScale);
        }
        const bass = input.bass * (1 - input.idleMix);
        this.breath = smooth(this.breath, bass, dt, 0.03, 0.25, env.timeScale);
        if (env.animations && !input.paused) this._rot += (dt / 60) * Math.PI * 2 * (1 - input.idleMix);
        this._time += dt;
        // Kick ripples: at most three at once, 750 ms each.
        if (input.beat > 0.5 && this._prevBeat <= 0.5 && this._ripples.length < 3 && input.idleMix < 0.5) this._ripples.push(this._time);
        this._prevBeat = input.beat;
        this._ripples = this._ripples.filter(t0 => this._time - t0 < 0.75);
    }

    draw(cr: Ctx, w: number, h: number, env: VizEnv, input: VizInput): void {
        const g = Halo.geometry(w, h);
        const n = this.spokeCount(w, h);
        this._half = n / 2;
        const r0 = g.coverRadius * (1 + 0.07 * this.breath) * 1.08 + 4;
        const maxLen = Math.max(4, g.radius - r0);
        const rot = this._rot;
        const bandAt = (k: number) => {
            // Mirror left/right: index 0 at the top (bass) to the bottom (treble).
            const i = k < n / 2 ? k : n - 1 - k;
            return clamp(i, 0, this._half - 1);
        };
        // Ripples (behind the spokes).
        for (const t0 of this._ripples) {
            const p = (this._time - t0) / 0.75;
            const e = 1 - Math.pow(1 - p, 2);
            setColor(cr, env.colors.at(0.1), (1 - p) * 0.45);
            cr.setLineWidth(1.2);
            cr.arc(g.cx, g.cy, g.coverRadius * 1.1 + (g.radius - g.coverRadius * 1.1) * e, 0, Math.PI * 2);
            cr.stroke();
        }
        if (this.variant === 'spokes') {
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineWidth(2);
            for (let k = 0; k < n; k++) {
                const b = bandAt(k);
                const lvl = Math.pow(clamp(this._lvl[b] ?? 0, 0, 1), 0.85);
                const len = Math.max(0, lvl * maxLen);
                const a = rot + ((k + 0.5) / n) * Math.PI * 2;
                const c = env.colors.at(this._half > 1 ? b / (this._half - 1) : 0);
                const sx = Math.sin(a);
                const sy = -Math.cos(a);
                if (input.idleMix > 0.02) {
                    // Paused: spokes shrink to a ring of dots.
                    setColor(cr, c, input.idleMix * 0.6);
                    cr.arc(g.cx + sx * (r0 + 1), g.cy + sy * (r0 + 1), 1.3, 0, Math.PI * 2);
                    cr.fill();
                }
                if (len < 1) continue;
                const tip = env.colors.tip(c, input.beat * 0.5);
                const grad = new Cairo.LinearGradient(g.cx + sx * r0, g.cy + sy * r0, g.cx + sx * (r0 + len), g.cy + sy * (r0 + len));
                grad.addColorStopRGBA(0, c.r, c.g, c.b, 0.85);
                grad.addColorStopRGBA(1, tip.r, tip.g, tip.b, 1);
                cr.setSource(grad);
                cr.moveTo(g.cx + sx * r0, g.cy + sy * r0);
                cr.lineTo(g.cx + sx * (r0 + len), g.cy + sy * (r0 + len));
                cr.stroke();
            }
        } else {
            const ring = (arr: Float32Array): Array<[number, number]> => {
                const pts: Array<[number, number]> = [];
                const m = n / 2;
                for (let k = 0; k < m; k++) {
                    const kk = k * 2;
                    const b = bandAt(kk);
                    const lvl = Math.pow(clamp(arr[b] ?? 0, 0, 1), 0.85);
                    const a = rot + ((kk + 0.5) / n) * Math.PI * 2;
                    const r = r0 + lvl * maxLen * 0.8 + 1;
                    pts.push([g.cx + Math.sin(a) * r, g.cy - Math.cos(a) * r]);
                }
                return pts;
            };
            const closed = (pts: Array<[number, number]>) => {
                const m = pts.length;
                const ext = [pts[m - 1], ...pts, pts[0], pts[1]] as Array<[number, number]>;
                cr.newPath();
                smoothPath(cr, ext.slice(1, -1).concat([ext[1] as [number, number]]));
                cr.closePath();
            };
            const c0 = env.colors.at(0.5);
            const slow = ring(this._slow);
            closed(slow);
            setColor(cr, c0, 0.4);
            cr.setLineWidth(1.2);
            cr.stroke();
            const fast = ring(this._lvl);
            closed(fast);
            setColor(cr, c0, 0.25);
            cr.fillPreserve();
            setColor(cr, env.colors.tip(c0, input.beat), 1);
            cr.setLineWidth(2);
            cr.stroke();
        }
    }
}
