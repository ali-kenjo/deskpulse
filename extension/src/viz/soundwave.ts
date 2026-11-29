/** Soundwave: scrolling time-history waveform (SoundCloud / DAW tape style); variants Mirror and Mountain. */
import Cairo from 'cairo';
import {capsule, setColor, smoothPath, type Ctx} from '../draw.js';
import {clamp} from '../format.js';
import {smooth, type Design, type VizEnv, type VizInput} from './common.js';

export type SoundwaveVariant = 'mirror' | 'mountain';

const MAX_SLICES = 96;

export class Soundwave implements Design {
    variant: SoundwaveVariant = 'mirror';
    private _amp = new Float32Array(MAX_SLICES);
    private _tone = new Float32Array(MAX_SLICES);
    private _head = 0;
    private _acc = 0;
    private _env = 0;
    private _toneSmooth = 0.35;

    bandCount(): number {
        // Uses RMS/peak + tonal balance; 16 bands keeps D-Bus traffic tiny while retaining rich tone color.
        return 16;
    }

    animating(input: VizInput): boolean {
        if (input.idleMix < 1) return true;
        for (let i = 0; i < MAX_SLICES; i++) {
            if ((this._amp[i] ?? 0) > 0.004) return true;
        }
        return false;
    }

    update(dt: number, input: VizInput, env: VizEnv): void {
        const activeMix = 1 - input.idleMix;
        const energy = clamp(Math.pow(clamp(input.peak * 0.62 + input.rms * 0.45 + input.beat * 0.16, 0, 1), 0.85) * activeMix, 0, 1);
        this._env = smooth(this._env, energy, dt, 0.02, 0.14, env.timeScale);
        const total = input.bass + input.lowMid + input.highMid + input.treble;
        const toneTarget = total > 0.08 ? clamp((input.lowMid * 0.35 + input.highMid * 0.85 + input.treble * 1.25) / total, 0, 1) : 0.35;
        this._toneSmooth = smooth(this._toneSmooth, toneTarget, dt, 0.08, 0.25, env.timeScale);

        // Push scrolling slices at ~22 Hz (frame-rate independent, slowed slightly by Smooth slider).
        const stepSec = 0.044 * clamp(env.timeScale, 0.6, 1.6);
        this._acc += dt;
        let pushed = 0;
        while (this._acc >= stepSec && pushed < 4) {
            this._acc -= stepSec;
            this._head = (this._head + 1) % MAX_SLICES;
            this._amp[this._head] = this._env;
            this._tone[this._head] = this._toneSmooth;
            pushed++;
        }
        if (input.idleMix >= 0.99) {
            // Gently damp remaining slices once settled idle so the loop cleanly stops.
            const decay = Math.exp(-dt / 0.35);
            for (let i = 0; i < MAX_SLICES; i++) this._amp[i] = (this._amp[i] ?? 0) * decay;
        }
    }

    private sliceAt(i: number, count: number): {amp: number; tone: number} {
        // Index 0 = oldest (left), count - 1 = newest (right).
        const age = count - 1 - i;
        const idx = ((this._head - age) % MAX_SLICES + MAX_SLICES) % MAX_SLICES;
        return {amp: this._amp[idx] ?? 0, tone: this._tone[idx] ?? 0.35};
    }

    draw(cr: Ctx, w: number, h: number, env: VizEnv, input: VizInput): void {
        const count = clamp(Math.floor(w / 6), 24, MAX_SLICES);
        const cy = h / 2;
        const maxHalf = Math.max(6, h / 2 - 4);

        if (this.variant === 'mountain') {
            this.drawMountain(cr, w, h, cy, maxHalf, count, env, input);
            return;
        }

        // Mirror capsule tape (SoundCloud style).
        const bw = Math.max(2.2, (w / count) * 0.56);
        const stride = w / count;
        const glow = env.frosted;
        for (let i = 0; i < count; i++) {
            const u = i / Math.max(1, count - 1);
            const edgeFade = Math.min(1, u / 0.1) * Math.min(1, (1 - u) / 0.04);
            const sl = this.sliceAt(i, count);
            const halfH = Math.max(bw * 0.5, sl.amp * maxHalf * edgeFade);
            const x = i * stride + (stride - bw) * 0.5;
            const c = env.colors.at(clamp(u * 0.55 + sl.tone * 0.45, 0, 1));
            const tip = env.colors.tip(c, i >= count - 3 ? input.beat : input.beat * 0.35);
            const alpha = (0.35 + 0.65 * Math.min(1, sl.amp * 1.4 + 0.15)) * (1 - 0.45 * input.idleMix) * Math.max(0.25, edgeFade);

            if (glow && sl.amp > 0.25) {
                capsule(cr, x - 2, cy - halfH - 2, bw + 4, halfH * 2 + 4);
                setColor(cr, tip, 0.11 * edgeFade);
                cr.fill();
            }
            capsule(cr, x, cy - halfH, bw, halfH * 2);
            setColor(cr, sl.amp > 0.55 ? tip : c, alpha);
            cr.fill();
        }
    }

    private drawMountain(cr: Ctx, w: number, h: number, cy: number, maxHalf: number, count: number, env: VizEnv, input: VizInput): void {
        const upper: Array<[number, number]> = [];
        const lower: Array<[number, number]> = [];
        for (let i = 0; i < count; i++) {
            const u = i / Math.max(1, count - 1);
            const leftEase = Math.sin(Math.min(1, u / 0.14) * Math.PI * 0.5);
            const rightEase = Math.sin(Math.min(1, (1 - u) / 0.1) * Math.PI * 0.5);
            const edgeFade = leftEase * rightEase;
            const sl = this.sliceAt(i, count);
            const dy = sl.amp * maxHalf * edgeFade;
            upper.push([u * w, cy - dy]);
            lower.push([u * w, cy + dy]);
        }
        const stops = Array.from({length: 7}, (_, s) => env.colors.at(s / 6));
        const horiz = (alpha: number): Cairo.LinearGradient => {
            const g = new Cairo.LinearGradient(0, 0, w, 0);
            stops.forEach((c, s) => g.addColorStopRGBA(s / 6, c.r, c.g, c.b, alpha));
            return g;
        };

        // Filled mirrored silhouette.
        cr.save();
        cr.newPath();
        smoothPath(cr, upper, true);
        smoothPath(cr, [...lower].reverse(), false);
        cr.closePath();
        cr.clip();
        cr.setSource(horiz(1));
        const vmask = new Cairo.LinearGradient(0, 0, 0, h);
        const a = 0.42 * (1 - 0.5 * input.idleMix);
        vmask.addColorStopRGBA(0, 0, 0, 0, a);
        vmask.addColorStopRGBA(0.5, 0, 0, 0, a * 0.35);
        vmask.addColorStopRGBA(1, 0, 0, 0, a);
        cr.mask(vmask);
        cr.restore();

        // Crisp glowing upper and lower horizon crests.
        const stroke = (pts: Array<[number, number]>, alpha: number, width: number) => {
            cr.newPath();
            smoothPath(cr, pts);
            cr.setSource(horiz(alpha));
            cr.setLineWidth(width);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.stroke();
        };
        if (env.frosted) {
            stroke(upper, 0.14 * (1 - 0.5 * input.idleMix), 5.5);
            stroke(lower, 0.11 * (1 - 0.5 * input.idleMix), 5.0);
        }
        stroke(upper, 0.95 - 0.4 * input.idleMix, 1.8);
        stroke(lower, 0.7 - 0.35 * input.idleMix, 1.4);

        setColor(cr, env.palette.textFaint, 0.25);
        cr.setLineWidth(1);
        cr.moveTo(0, cy);
        cr.lineTo(w, cy);
        cr.stroke();
    }
}
