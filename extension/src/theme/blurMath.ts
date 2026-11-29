/** Pure pixel math for the frosted-glass backdrop (zero GI imports; unit-tested in Node). */

/** Relative sRGB luminance (0..1) from 8-bit RGB channels. */
export function luma(r: number, g: number, b: number): number {
    const f = (v: number) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Separable box blur, `passes` times, on an RGB buffer. */
export function boxBlurRgb(src: Uint8Array, w: number, h: number, radius: number, passes = 3): Uint8Array {
    if (radius < 1 || w < 1 || h < 1) return new Uint8Array(src);
    const a: Uint8Array = new Uint8Array(src);
    const b: Uint8Array = new Uint8Array(src.length);
    const win = radius * 2 + 1;
    for (let p = 0; p < passes; p++) {
        // horizontal a -> b
        for (let y = 0; y < h; y++) {
            for (let c = 0; c < 3; c++) {
                let sum = 0;
                const row = y * w * 3 + c;
                for (let i = -radius; i <= radius; i++) sum += a[row + Math.min(w - 1, Math.max(0, i)) * 3] ?? 0;
                for (let x = 0; x < w; x++) {
                    b[row + x * 3] = Math.round(sum / win);
                    const add = Math.min(w - 1, x + radius + 1);
                    const sub = Math.max(0, x - radius);
                    sum += (a[row + add * 3] ?? 0) - (a[row + sub * 3] ?? 0);
                }
            }
        }
        // vertical b -> a
        for (let x = 0; x < w; x++) {
            for (let c = 0; c < 3; c++) {
                let sum = 0;
                const col = x * 3 + c;
                for (let i = -radius; i <= radius; i++) sum += b[col + Math.min(h - 1, Math.max(0, i)) * w * 3] ?? 0;
                for (let y = 0; y < h; y++) {
                    a[col + y * w * 3] = Math.round(sum / win);
                    const add = Math.min(h - 1, y + radius + 1);
                    const sub = Math.max(0, y - radius);
                    sum += (b[col + add * w * 3] ?? 0) - (b[col + sub * w * 3] ?? 0);
                }
            }
        }
    }
    return a;
}
