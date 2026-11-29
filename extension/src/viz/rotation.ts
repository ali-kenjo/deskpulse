/** Pure rotation geometry helpers shared by all sound visualizers (unit-tested in Node). */

export interface RotatedBox {
    /** Normalized integer angle in [0, 360). */
    deg: number;
    /** Rotation angle in radians. */
    rad: number;
    /** Logical width & height the visualizer draws into before Cairo rotation. */
    drawW: number;
    drawH: number;
    /** Uniform scale (<= 1) so non-cardinal angles fit cleanly inside (w, h) without clipping. */
    scale: number;
    /** True when the primary horizontal/vertical axes are swapped (around 90° or 270°). */
    swapped: boolean;
}

export function normalizeAngle(deg: number): number {
    if (!Number.isFinite(deg)) return 0;
    return ((Math.round(deg) % 360) + 360) % 360;
}

export function isVerticalOrientation(deg: number): boolean {
    const a = normalizeAngle(deg);
    return (a >= 45 && a < 135) || (a >= 225 && a < 315);
}

/**
 * Compute the logical drawing rectangle and scale factor for rotating a visualizer inside (w, h).
 * At 90° and 270° the logical width & height swap cleanly so vertical visualizers span full height.
 */
export function rotatedBox(w: number, h: number, deg: number): RotatedBox {
    const a = normalizeAngle(deg);
    const rad = (a * Math.PI) / 180;
    const swapped = isVerticalOrientation(a);
    const drawW = swapped ? h : w;
    const drawH = swapped ? w : h;
    if (a === 0 || a === 90 || a === 180 || a === 270) {
        return {deg: a, rad, drawW, drawH, scale: 1, swapped};
    }
    const c = Math.abs(Math.cos(rad));
    const s = Math.abs(Math.sin(rad));
    const bw = drawW * c + drawH * s;
    const bh = drawW * s + drawH * c;
    const scale = Math.min(1, w / Math.max(1, bw), h / Math.max(1, bh));
    return {deg: a, rad, drawW, drawH, scale, swapped};
}

/** True when switching from oldDeg to newDeg crosses between horizontal and vertical layout. */
export function shouldSwapAspect(oldDeg: number, newDeg: number): boolean {
    return isVerticalOrientation(oldDeg) !== isVerticalOrientation(newDeg);
}
