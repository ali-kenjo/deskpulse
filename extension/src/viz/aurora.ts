/** Aurora: four soft ribbons of light, almost part of the wallpaper. */
import Cairo from 'cairo';
import type {Ctx} from '../draw.js';
import {clamp} from '../format.js';
import {smooth, type Design, type VizEnv, type VizInput} from './common.js';

const PERIODS = [20, 13, 10, 6]; // seconds, bass → treble
const LAYER_W = [1, 0.72, 0.46, 0.22];
const LAYER_A = [0.07, 0.11, 0.17, 0.26];

export class Aurora implements Design {
    private _lvl = [0, 0, 0, 0];
    private _phase = 0;
    private _drift = 1;

    bandCount(): number {
        return 8;
    }

    animating(input: VizInput): boolean {
        return input.idleMix < 1 || this._drift > 0.01 || this._lvl.some(v => v > 0.003);
    }

    update(dt: number, input: VizInput, env: VizEnv): void {
        const targets = [input.bass, input.lowMid, input.highMid, input.treble];
        for (let i = 0; i < 4; i++) {
            this._lvl[i] = smooth(this._lvl[i] ?? 0, (targets[i] ?? 0) * (1 - input.idleMix), dt, 0.08, 0.5, env.timeScale);
        }
        // Drifts to a stop in the idle pose; no drift at all when animations are off.
        const target = env.animations ? 1 - input.idleMix : 0;
        this._drift = smooth(this._drift, target, dt, 0.4, 1.2, 1);
        this._phase += dt * this._drift;
    }

    draw(cr: Ctx, w: number, h: number, env: VizEnv, input: VizInput): void {
        const additive = env.frosted && env.palette.dark;
        cr.save();
        if (additive) cr.setOperator(Cairo.Operator.ADD);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        const intensityIdle = 1 - 0.55 * input.idleMix;
        const swell = 1 + 0.12 * input.beat;
        const t = this._phase;
        const baseY = [0.8, 0.6, 0.42, 0.26];
        const steps = Math.max(24, Math.floor(w / 10));
        for (let k = 0; k < 4; k++) {
            const lvl = clamp(this._lvl[k] ?? 0, 0, 1);
            const c = env.colors.at(k / 3);
            const period = PERIODS[k] ?? 10;
            const amp = h * (0.05 + 0.07 * lvl);
            const thick = h * (0.11 + 0.2 * lvl);
            const pts: Array<[number, number]> = [];
            for (let s = 0; s <= steps; s++) {
                const u = s / steps;
                const wave =
                    Math.sin(Math.PI * 2 * (u * 1.1 + t / period) + k * 1.7) +
                    0.6 * Math.sin(Math.PI * 2 * (u * 2.3 - t / (period * 0.7)) + k * 0.9);
                pts.push([u * w, h * (baseY[k] ?? 0.5) - lvl * h * 0.08 + (wave / 1.6) * amp]);
            }
            for (let layer = 0; layer < 4; layer++) {
                const a = (LAYER_A[layer] ?? 0.1) * intensityIdle * swell * (0.55 + 0.9 * lvl);
                const shimmer = k === 3 ? 1 + 0.2 * lvl * Math.sin(t * 19 + layer) : 1;
                const g = new Cairo.LinearGradient(0, 0, w, 0);
                const col = (alpha: number) => [c.r, c.g, c.b, clamp(alpha, 0, 1)] as const;
                g.addColorStopRGBA(0, ...col(0));
                g.addColorStopRGBA(0.14, ...col(a * shimmer));
                g.addColorStopRGBA(0.86, ...col(a * shimmer));
                g.addColorStopRGBA(1, ...col(0));
                cr.setSource(g);
                cr.setLineWidth(thick * (LAYER_W[layer] ?? 1));
                cr.newPath();
                pts.forEach((p, i) => (i === 0 ? cr.moveTo(p[0], p[1]) : cr.lineTo(p[0], p[1])));
                cr.stroke();
            }
        }
        cr.restore();
    }
}
