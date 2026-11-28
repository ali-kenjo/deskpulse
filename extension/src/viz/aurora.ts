/** Aurora: four soft ribbons of light, almost part of the wallpaper. */
import Cairo from 'cairo';
import type {Ctx} from '../draw.js';
import {clamp} from '../format.js';
import {smooth, type Design, type VizEnv, type VizInput} from './common.js';

const PERIODS = [20, 13, 10, 6]; // seconds, bass → treble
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
        const intensityIdle = 1 - 0.55 * input.idleMix;
        const swell = 1 + 0.12 * input.beat;
        const t = this._phase;
        const baseY = [0.8, 0.6, 0.42, 0.26];
        // One quad per column with its own soft vertical gradient: cheap, and the four stacked strokes of
        // the design collapse into the triangle profile they add up to.
        const steps = clamp(Math.floor(w / 4), 40, 160);
        cr.setAntialias(Cairo.Antialias.NONE); // pixel-aligned columns tile without seams; their soft edges are transparent anyway
        for (let k = 0; k < 4; k++) {
            const lvl = clamp(this._lvl[k] ?? 0, 0, 1);
            const c = env.colors.at(k / 3);
            const period = PERIODS[k] ?? 10;
            const amp = h * (0.05 + 0.07 * lvl);
            const half = (h * (0.11 + 0.2 * lvl)) / 2;
            const peakAlpha = LAYER_A.reduce((a, b) => a + b, 0) * intensityIdle * swell * (0.55 + 0.9 * lvl);
            const ys: number[] = [];
            for (let s = 0; s <= steps; s++) {
                const u = s / steps;
                const wave =
                    Math.sin(Math.PI * 2 * (u * 1.1 + t / period) + k * 1.7) +
                    0.6 * Math.sin(Math.PI * 2 * (u * 2.3 - t / (period * 0.7)) + k * 0.9);
                ys.push(h * (baseY[k] ?? 0.5) - lvl * h * 0.08 + (wave / 1.6) * amp);
            }
            for (let s = 0; s < steps; s++) {
                const u = (s + 0.5) / steps;
                const edge = Math.min(1, Math.min(u, 1 - u) / 0.14);
                const shimmer = k === 3 ? 1 + 0.2 * lvl * Math.sin(t * 19 + s * 0.7) : 1;
                const a = clamp(peakAlpha * edge * shimmer, 0, 1);
                if (a < 0.004) continue;
                const x0 = Math.round((s / steps) * w);
                const x1 = Math.round(((s + 1) / steps) * w);
                if (x1 <= x0) continue;
                const y0 = ys[s] ?? 0;
                const y1 = ys[s + 1] ?? y0;
                const yc = (y0 + y1) / 2;
                const g = new Cairo.LinearGradient(0, yc - half, 0, yc + half);
                g.addColorStopRGBA(0, c.r, c.g, c.b, 0);
                g.addColorStopRGBA(0.5, c.r, c.g, c.b, a);
                g.addColorStopRGBA(1, c.r, c.g, c.b, 0);
                cr.setSource(g);
                cr.newPath();
                cr.moveTo(x0, y0 - half);
                cr.lineTo(x1, y1 - half);
                cr.lineTo(x1, y1 + half);
                cr.lineTo(x0, y0 + half);
                cr.closePath();
                cr.fill();
            }
        }
        cr.restore();
    }
}
