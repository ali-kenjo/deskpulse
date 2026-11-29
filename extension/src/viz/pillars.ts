/** Pillars: punchy capsule bars, with peak caps; variants Rise, Mirror and LED. */
import {capsule, roundRect, setColor, type Ctx} from '../draw.js';
import {clamp} from '../format.js';
import Cairo from 'cairo';
import {lighten, type Color} from '../theme/tokens.js';
import {smooth, type Design, type VizEnv, type VizInput} from './common.js';

export type PillarsVariant = 'rise' | 'mirror' | 'led';

export class Pillars implements Design {
    private _lvl = new Float32Array(48);
    private _cap = new Float32Array(48);
    private _hold = new Float32Array(48);
    private _vel = new Float32Array(48);
    private _n = 24;
    variant: PillarsVariant = 'rise';

    bandCount(w: number): number {
        return clamp(Math.floor(w / 13), 10, 48);
    }

    animating(input: VizInput): boolean {
        if (input.idleMix < 1) return true;
        return this._lvl.some(v => v > 0.002) || this._cap.some(v => v > 0.002);
    }

    update(dt: number, input: VizInput, env: VizEnv): void {
        const n = this._n;
        for (let i = 0; i < n; i++) {
            const t = (input.bands[i] ?? 0) * (1 - input.idleMix);
            const v = smooth(this._lvl[i] ?? 0, t, dt, 0.025, 0.16, env.timeScale);
            this._lvl[i] = v;
            // Peak cap: hold 350 ms, then fall with gravity (≈ 2.4 levels/s²).
            if (v >= (this._cap[i] ?? 0)) {
                this._cap[i] = v;
                this._hold[i] = 0.35 * env.timeScale;
                this._vel[i] = 0;
            } else if ((this._hold[i] ?? 0) > 0) {
                this._hold[i] = (this._hold[i] ?? 0) - dt;
            } else {
                this._vel[i] = (this._vel[i] ?? 0) + 2.4 * dt;
                this._cap[i] = Math.max(v, (this._cap[i] ?? 0) - (this._vel[i] ?? 0) * dt);
            }
        }
    }

    draw(cr: Ctx, w: number, h: number, env: VizEnv, input: VizInput): void {
        const n = this.bandCount(w);
        this._n = n;
        const bw = w / (n + 0.55 * (n - 1));
        const gap = bw * 0.55;
        const glow = env.frosted && this.variant !== 'led';
        const baseline = this.variant === 'mirror' ? h / 2 : h - 1;
        const maxH = this.variant === 'mirror' ? h / 2 - 2 : h - 4;
        const reflect = this.variant === 'rise' && env.frosted ? h * 0.15 : 0;
        const usableH = maxH - (reflect > 0 ? reflect * 0.4 : 0);
        for (let i = 0; i < n; i++) {
            const x = i * (bw + gap);
            const t = n > 1 ? i / (n - 1) : 0;
            const base = env.colors.at(t);
            const tip = env.colors.tip(base, input.beat);
            const lvl = Math.pow(clamp(this._lvl[i] ?? 0, 0, 1), 0.85);
            const barH = Math.max(bw, lvl * usableH);
            const capLvl = Math.pow(clamp(this._cap[i] ?? 0, 0, 1), 0.85);
            const capH = bw * 0.36;
            const capY = Math.max(barH + 3, capLvl * usableH + 3);
            if (this.variant === 'led') {
                this.drawLed(cr, x, bw, baseline, usableH, lvl, capLvl, base, tip, env);
                continue;
            }
            const shape = (grow: number) => {
                if (this.variant === 'mirror') capsule(cr, x - grow, baseline - barH - grow, bw + grow * 2, barH * 2 + grow * 2);
                else capsule(cr, x - grow, baseline - barH - grow, bw + grow * 2, barH + grow * 2);
            };
            if (glow && lvl > 0.06) {
                // Glow = wider, low-opacity copies in a flat colour (no blur, no gradient: cheap).
                shape(6);
                setColor(cr, tip, 0.07);
                cr.fill();
                shape(3);
                setColor(cr, tip, 0.13);
                cr.fill();
            }
            // Base colour plus a lighter tip: two flat fills (gradient fills are several times slower in Cairo).
            shape(0);
            setColor(cr, base);
            cr.fill();
            const tipH = Math.min(barH, Math.max(bw, barH * 0.4));
            if (this.variant === 'mirror') {
                capsule(cr, x, baseline - barH, bw, tipH);
                setColor(cr, tip, 0.6);
                cr.fill();
                capsule(cr, x, baseline + barH - tipH, bw, tipH);
                cr.fill();
            } else {
                capsule(cr, x, baseline - barH, bw, tipH);
                setColor(cr, tip, 0.6);
                cr.fill();
            }
            // peak caps
            if (capLvl * usableH > barH + 1) {
                setColor(cr, tip, 0.9);
                capsule(cr, x, baseline - capY - capH, bw, capH);
                cr.fill();
                if (this.variant === 'mirror') {
                    capsule(cr, x, baseline + capY, bw, capH);
                    cr.fill();
                }
            }
            if (reflect > 0) {
                const rg = new Cairo.LinearGradient(0, baseline + 2, 0, baseline + 2 + reflect);
                rg.addColorStopRGBA(0, base.r, base.g, base.b, 0.16);
                rg.addColorStopRGBA(1, base.r, base.g, base.b, 0);
                capsule(cr, x, baseline + 2, bw, Math.min(reflect, barH * 0.5));
                cr.setSource(rg);
                cr.fill();
            }
        }
        // Idle pose: a row of dots.
        if (input.idleMix > 0.01) {
            for (let i = 0; i < n; i++) {
                const x = i * (bw + gap);
                const c = env.colors.at(n > 1 ? i / (n - 1) : 0);
                setColor(cr, c, input.idleMix * 0.55);
                cr.arc(x + bw / 2, baseline - bw / 2, bw / 2, 0, Math.PI * 2);
                cr.fill();
            }
        }
    }

    private drawLed(cr: Ctx, x: number, bw: number, baseline: number, usableH: number, lvl: number, capLvl: number, base: Color, tip: Color, env: VizEnv): void {
        const segH = Math.max(3, bw * 0.62);
        const gap = Math.max(2, segH * 0.4);
        const count = Math.max(2, Math.floor((usableH + gap) / (segH + gap)));
        const lit = Math.round(lvl * count);
        const capSeg = Math.min(count - 1, Math.round(capLvl * count));
        for (let s = 0; s < count; s++) {
            const y = baseline - (s + 1) * segH - s * gap;
            const frac = s / Math.max(1, count - 1);
            const c = s >= count - 2 ? lighten(tip, 0.1) : s > count * 0.7 ? tip : base;
            const on = s < lit || (s === capSeg && capLvl > 0.02);
            roundRect(cr, x, y, bw, segH, Math.min(bw, segH) / 3);
            setColor(cr, c, on ? 1 : env.palette.dark ? 0.075 : 0.08);
            cr.fill();
            void frac;
        }
    }
}
