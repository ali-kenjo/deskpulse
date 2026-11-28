/** Silk: smooth fabric-like curves in three layers; variants Single and Stereo Lens. */
import Cairo from 'cairo';
import {setColor, smoothPath, type Ctx} from '../draw.js';
import {clamp} from '../format.js';
import {smooth, type Design, type VizEnv, type VizInput} from './common.js';

export type SilkVariant = 'single' | 'stereo';

const SETTLE = [0.16, 0.45, 1.0]; // front, middle, back (seconds)
const FILL_ALPHA = [0.4, 0.24, 0.16];

function smoothstep(e0: number, e1: number, x: number): number {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
}

export class Silk implements Design {
    variant: SilkVariant = 'single';
    private _l: Float32Array[] = [new Float32Array(56), new Float32Array(56), new Float32Array(56)];
    private _r: Float32Array[] = [new Float32Array(56), new Float32Array(56), new Float32Array(56)];
    private _n = 16;

    bandCount(w: number): number {
        return clamp(Math.round(w / 9), 16, 56);
    }

    animating(input: VizInput): boolean {
        return input.idleMix < 1 || this._l.some(a => a.some(v => v > 0.003));
    }

    update(dt: number, input: VizInput, env: VizEnv): void {
        const n = this._n;
        for (let k = 0; k < 3; k++) {
            const settle = SETTLE[k] ?? 0.2;
            const lk = this._l[k] as Float32Array;
            const rk = this._r[k] as Float32Array;
            for (let i = 0; i < n; i++) {
                const tl = (input.bands[i] ?? 0) * (1 - input.idleMix);
                const tr = (input.right[i] ?? input.bands[i] ?? 0) * (1 - input.idleMix);
                lk[i] = smooth(lk[i] ?? 0, tl, dt, settle * 0.25, settle, env.timeScale);
                rk[i] = smooth(rk[i] ?? 0, tr, dt, settle * 0.25, settle, env.timeScale);
            }
        }
    }

    private points(vals: Float32Array, n: number, w: number, base: number, span: number, dir: number): Array<[number, number]> {
        const out: Array<[number, number]> = [];
        for (let i = 0; i < n; i++) {
            const x = (i / (n - 1)) * w;
            const u = i / (n - 1);
            const taper = smoothstep(0, 0.1, u) * smoothstep(0, 0.1, 1 - u);
            const v = Math.pow(clamp(vals[i] ?? 0, 0, 1), 0.9) * taper;
            out.push([x, base + dir * v * span]);
        }
        return out;
    }

    draw(cr: Ctx, w: number, h: number, env: VizEnv, input: VizInput): void {
        const n = this.bandCount(w);
        this._n = n;
        const stereo = this.variant === 'stereo';
        const stops = Array.from({length: 7}, (_, s) => env.colors.at(s / 6));
        // Horizontal bass → treble gradients; one per alpha level, built once per frame.
        const horiz = (alpha: number): Cairo.LinearGradient => {
            const g = new Cairo.LinearGradient(0, 0, w, 0);
            stops.forEach((c, s) => g.addColorStopRGBA(s / 6, c.r, c.g, c.b, alpha));
            return g;
        };
        const solid = horiz(1);
        const lineFront = horiz(1);
        const lineMid = horiz(0.45);
        const glowA = env.frosted ? horiz(0.1) : null;
        const glowB = env.frosted ? horiz(0.16) : null;
        const idleLine = input.idleMix > 0.01 ? horiz(0.55 * input.idleMix) : null;
        const halves = stereo ? [{base: h / 2 - 1, span: h / 2 - 4, dir: -1, set: this._l}, {base: h / 2 + 1, span: h / 2 - 4, dir: 1, set: this._r}] : [{base: h - 1.5, span: h - 6, dir: -1, set: this._l}];
        for (const half of halves) {
            // Back to front so the fast layer sits on top.
            for (let k = 2; k >= 0; k--) {
                const pts = this.points(half.set[k] as Float32Array, n, w, half.base, half.span, half.dir);
                this.fillLayer(cr, pts, h, half.base, half.dir, solid, (FILL_ALPHA[k] ?? 0.2) * (1 - 0.35 * input.idleMix));
                if (k === 0) {
                    if (glowA && glowB) {
                        this.stroke(cr, pts, glowA, 7);
                        this.stroke(cr, pts, glowB, 4);
                    }
                    this.stroke(cr, pts, lineFront, 2);
                } else if (k === 1) {
                    this.stroke(cr, pts, lineMid, 1.25);
                }
            }
        }
        if (stereo) {
            setColor(cr, env.palette.textFaint, 0.5);
            cr.setLineWidth(1);
            cr.moveTo(0, h / 2);
            cr.lineTo(w, h / 2);
            cr.stroke();
        }
        if (idleLine) {
            // Idle pose: one flat, soft line.
            cr.setSource(idleLine);
            cr.setLineWidth(1.6);
            cr.newPath();
            for (const half of halves) {
                cr.moveTo(0, half.base);
                cr.lineTo(w, half.base);
            }
            cr.stroke();
        }
    }

    private fillLayer(cr: Ctx, pts: Array<[number, number]>, h: number, base: number, dir: number, src: Cairo.LinearGradient, alpha: number): void {
        const first = pts[0] as [number, number];
        const last = pts[pts.length - 1] as [number, number];
        cr.save();
        cr.newPath();
        cr.moveTo(first[0], base);
        smoothPath(cr, pts, false);
        cr.lineTo(last[0], base);
        cr.closePath();
        cr.clip();
        // The colour comes from the horizontal gradient, the fade towards the baseline from a vertical alpha mask.
        cr.setSource(src);
        const fade = new Cairo.LinearGradient(0, base + dir * (h / 2), 0, base);
        fade.addColorStopRGBA(0, 0, 0, 0, alpha);
        fade.addColorStopRGBA(1, 0, 0, 0, 0);
        cr.mask(fade);
        cr.restore();
    }

    private stroke(cr: Ctx, pts: Array<[number, number]>, src: Cairo.LinearGradient, width: number): void {
        cr.newPath();
        smoothPath(cr, pts);
        cr.setSource(src);
        cr.setLineWidth(width);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.stroke();
    }
}
