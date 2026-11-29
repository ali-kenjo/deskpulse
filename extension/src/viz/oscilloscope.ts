/** Oscilloscope: real-time zero-crossing-stabilized PCM waveform; variants Line, Dual (stereo) and Fill. */
import Cairo from 'cairo';
import {setColor, smoothPath, type Ctx} from '../draw.js';
import {clamp} from '../format.js';
import {smooth, type Design, type VizEnv, type VizInput} from './common.js';

export type OscilloscopeVariant = 'line' | 'dual' | 'fill';

function smoothstep(e0: number, e1: number, x: number): number {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
}

export class Oscilloscope implements Design {
    variant: OscilloscopeVariant = 'line';
    private _l = new Float32Array(128);
    private _r = new Float32Array(128);
    private _n = 64;

    bandCount(w: number): number {
        return clamp(Math.round(w / 4), 48, 128);
    }

    animating(input: VizInput): boolean {
        if (input.idleMix < 1) return true;
        for (let i = 0; i < this._n; i++) {
            if (Math.abs(this._l[i] ?? 0) > 0.003 || Math.abs(this._r[i] ?? 0) > 0.003) return true;
        }
        return false;
    }

    update(dt: number, input: VizInput, env: VizEnv): void {
        const n = this._n;
        const mix = 1 - input.idleMix;
        const srcLen = Math.max(2, input.waveLen || n);
        for (let i = 0; i < n; i++) {
            const idx = Math.min(srcLen - 1, Math.round((i / Math.max(1, n - 1)) * (srcLen - 1)));
            const tl = (input.wave[idx] ?? 0) * mix;
            const tr = (input.waveRight[idx] ?? tl) * mix;
            // Fast response keeps real-time transients crisp without jittering.
            this._l[i] = smooth(this._l[i] ?? 0, tl, dt, 0.016, 0.055, env.timeScale);
            this._r[i] = smooth(this._r[i] ?? 0, tr, dt, 0.016, 0.055, env.timeScale);
        }
    }

    private curvePoints(arr: Float32Array, n: number, w: number, cy: number, amp: number, scale = 1): Array<[number, number]> {
        const pts: Array<[number, number]> = [];
        for (let i = 0; i < n; i++) {
            const u = i / Math.max(1, n - 1);
            // Smoothly anchor endpoints to the center axis so the trace sits cleanly inside rounded cards.
            const taper = smoothstep(0, 0.07, u) * smoothstep(0, 0.07, 1 - u);
            const y = cy - clamp((arr[i] ?? 0) * scale, -1, 1) * amp * taper;
            pts.push([u * w, y]);
        }
        return pts;
    }

    draw(cr: Ctx, w: number, h: number, env: VizEnv, input: VizInput): void {
        const n = this.bandCount(w);
        this._n = n;
        const cy = h / 2;
        const amp = Math.max(6, h / 2 - 6);
        const stops = Array.from({length: 7}, (_, s) => env.colors.at(s / 6));
        const horiz = (alpha: number, reverse = false): Cairo.LinearGradient => {
            const g = new Cairo.LinearGradient(0, 0, w, 0);
            stops.forEach((c, s) => {
                const col = reverse ? (stops[6 - s] ?? c) : c;
                const bright = env.colors.tip(col, input.beat * 0.45);
                g.addColorStopRGBA(s / 6, bright.r, bright.g, bright.b, alpha);
            });
            return g;
        };

        // Subtle center guide line.
        setColor(cr, env.palette.textFaint, 0.22 * (1 - 0.4 * input.idleMix));
        cr.setLineWidth(1);
        cr.moveTo(0, cy);
        cr.lineTo(w, cy);
        cr.stroke();

        const ptsL = this.curvePoints(this._l, n, w, cy, amp);

        if (this.variant === 'fill') {
            this.drawFillVariant(cr, ptsL, w, h, cy, amp, env, input, horiz);
            return;
        }

        if (this.variant === 'dual') {
            const ptsR = this.curvePoints(this._r, n, w, cy, amp);
            // Translucent ribbon between Left and Right channels highlights stereo width.
            cr.save();
            cr.newPath();
            smoothPath(cr, ptsL, true);
            for (let i = ptsR.length - 1; i >= 0; i--) {
                const p = ptsR[i] as [number, number];
                cr.lineTo(p[0], p[1]);
            }
            cr.closePath();
            cr.setSource(horiz(0.16 * (1 - 0.5 * input.idleMix)));
            cr.fill();
            cr.restore();

            if (env.frosted) {
                this.stroke(cr, ptsR, horiz(0.12, true), 5);
                this.stroke(cr, ptsL, horiz(0.14), 5.5);
            }
            this.stroke(cr, ptsR, horiz(0.82, true), 1.6);
            this.stroke(cr, ptsL, horiz(0.98), 2.0);
            return;
        }

        // Classic Line scope with soft Frosted Glass aura.
        if (env.frosted) {
            this.stroke(cr, ptsL, horiz(0.1 * (1 - 0.5 * input.idleMix)), 8);
            this.stroke(cr, ptsL, horiz(0.2 * (1 - 0.4 * input.idleMix)), 4.2);
        }
        this.stroke(cr, ptsL, horiz(1 - 0.45 * input.idleMix), 2.1);
    }

    private drawFillVariant(
        cr: Ctx,
        ptsL: Array<[number, number]>,
        w: number,
        h: number,
        cy: number,
        amp: number,
        env: VizEnv,
        input: VizInput,
        horiz: (a: number, rev?: boolean) => Cairo.LinearGradient,
    ): void {
        const first = ptsL[0] as [number, number];
        const last = ptsL[ptsL.length - 1] as [number, number];
        // Main fill to center line using horizontal gradient masked by vertical fade.
        cr.save();
        cr.newPath();
        cr.moveTo(first[0], cy);
        smoothPath(cr, ptsL, false);
        cr.lineTo(last[0], cy);
        cr.closePath();
        cr.clip();
        cr.setSource(horiz(1));
        const mask = new Cairo.LinearGradient(0, 0, 0, h);
        const peakA = 0.44 * (1 - 0.5 * input.idleMix);
        mask.addColorStopRGBA(0, 0, 0, 0, peakA);
        mask.addColorStopRGBA(0.5, 0, 0, 0, 0.06);
        mask.addColorStopRGBA(1, 0, 0, 0, peakA);
        cr.mask(mask);
        cr.restore();

        // Subtle inverted echo trace for liquid symmetry.
        const echo = this.curvePoints(this._l, this._n, w, cy, amp, -0.45);
        this.stroke(cr, echo, horiz(0.32 * (1 - 0.5 * input.idleMix), true), 1.25);

        if (env.frosted) {
            this.stroke(cr, ptsL, horiz(0.11 * (1 - 0.5 * input.idleMix)), 7);
            this.stroke(cr, ptsL, horiz(0.2 * (1 - 0.4 * input.idleMix)), 3.8);
        }
        this.stroke(cr, ptsL, horiz(0.98 - 0.4 * input.idleMix), 2.0);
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
