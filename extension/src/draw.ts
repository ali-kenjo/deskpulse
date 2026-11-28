/** Cairo drawing primitives shared by all widgets. */
import Cairo from 'cairo';
import type {Color} from './theme/tokens.js';

export type Ctx = Cairo.Context;

export function setColor(cr: Ctx, c: Color, alpha = 1): void {
    cr.setSourceRGBA(c.r, c.g, c.b, c.a * alpha);
}

export function roundRect(cr: Ctx, x: number, y: number, w: number, h: number, r: number): void {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0);
    cr.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2);
    cr.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI);
    cr.arc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

/** Fully rounded bar: a capsule whose radius is half of its width. */
export function capsule(cr: Ctx, x: number, y: number, w: number, h: number): void {
    roundRect(cr, x, y, w, h, Math.min(w, h) / 2);
}

/** Smooth Catmull-Rom spline through points as Bézier segments (path only, no stroke). */
export function smoothPath(cr: Ctx, pts: Array<[number, number]>, move = true): void {
    if (pts.length === 0) return;
    const p0 = pts[0] as [number, number];
    if (move) cr.moveTo(p0[0], p0[1]);
    else cr.lineTo(p0[0], p0[1]);
    for (let i = 0; i < pts.length - 1; i++) {
        const a = (pts[i - 1] ?? pts[i]) as [number, number];
        const b = pts[i] as [number, number];
        const c = pts[i + 1] as [number, number];
        const d = (pts[i + 2] ?? pts[i + 1]) as [number, number];
        cr.curveTo(
            b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6,
            c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6,
            c[0], c[1],
        );
    }
}

export interface LineOpts {
    min?: number;
    max?: number;
    color: Color;
    fill?: boolean;
    lineWidth?: number;
}

/** 1.5 px line with a soft gradient fill, gaps for null values, no grid lines. */
export function lineGraph(cr: Ctx, data: Array<number | null>, x: number, y: number, w: number, h: number, o: LineOpts): void {
    const n = data.length;
    if (n < 2) return;
    const lo = o.min ?? 0;
    let hi = o.max ?? 100;
    if (hi <= lo) hi = lo + 1;
    const px = (i: number) => x + (i / (n - 1)) * w;
    const py = (v: number) => y + h - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (h - 2) - 1;
    const segments: Array<Array<[number, number]>> = [];
    let cur: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) {
        const v = data[i];
        if (v === null || v === undefined) {
            if (cur.length) segments.push(cur);
            cur = [];
        } else {
            cur.push([px(i), py(v)]);
        }
    }
    if (cur.length) segments.push(cur);
    for (const seg of segments) {
        if (seg.length < 2) continue;
        const first = seg[0] as [number, number];
        const last = seg[seg.length - 1] as [number, number];
        if (o.fill !== false) {
            const g = new Cairo.LinearGradient(0, y, 0, y + h);
            g.addColorStopRGBA(0, o.color.r, o.color.g, o.color.b, 0.32);
            g.addColorStopRGBA(1, o.color.r, o.color.g, o.color.b, 0);
            cr.newPath();
            cr.moveTo(first[0], y + h);
            smoothPath(cr, seg, false);
            cr.lineTo(last[0], y + h);
            cr.closePath();
            cr.setSource(g);
            cr.fill();
        }
        cr.newPath();
        smoothPath(cr, seg);
        setColor(cr, o.color);
        cr.setLineWidth(o.lineWidth ?? 1.5);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.stroke();
    }
}

/** Ring gauge: track plus an arc from the top, clockwise. */
export function ring(cr: Ctx, cx: number, cy: number, r: number, thickness: number, frac: number, color: Color, track: Color): void {
    cr.setLineWidth(thickness);
    cr.setLineCap(Cairo.LineCap.ROUND);
    setColor(cr, track);
    cr.newPath();
    cr.arc(cx, cy, r, 0, Math.PI * 2);
    cr.stroke();
    const f = Math.min(1, Math.max(0, frac));
    if (f > 0.002) {
        setColor(cr, color);
        cr.newPath();
        cr.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * f);
        cr.stroke();
    }
}

/** Horizontal progress bar with rounded ends. */
export function bar(cr: Ctx, x: number, y: number, w: number, h: number, frac: number, color: Color, track: Color): void {
    capsule(cr, x, y, w, h);
    setColor(cr, track);
    cr.fill();
    const f = Math.min(1, Math.max(0, frac));
    if (f > 0) {
        capsule(cr, x, y, Math.max(h, w * f), h);
        setColor(cr, color);
        cr.fill();
    }
}

/** Stacked horizontal bar of segments (fractions of the whole). */
export function stackedBar(cr: Ctx, x: number, y: number, w: number, h: number, parts: Array<{frac: number; color: Color}>, track: Color): void {
    cr.save();
    capsule(cr, x, y, w, h);
    setColor(cr, track);
    cr.fillPreserve();
    cr.clip();
    let off = 0;
    for (const p of parts) {
        const pw = Math.max(0, p.frac) * w;
        if (pw <= 0) continue;
        cr.rectangle(x + off, y, pw, h);
        setColor(cr, p.color);
        cr.fill();
        off += pw;
    }
    cr.restore();
}
