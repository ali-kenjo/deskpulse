/** Design tokens: the single place where spacing, radii, type and status colours are defined. */

export interface Color {
    r: number;
    g: number;
    b: number;
    a: number;
}

export const SPACE = 8;
export const RADIUS_CARD = 20;
export const RADIUS_CHIP = 10;
export const GRAPH_LINE = 1.5;
export const TRANSITION_MS = 200;

/** Default card sizes in logical pixels (before the global scale). */
export const SIZE_PRESETS: Record<string, Record<string, {w: number; h: number}>> = {
    cpu: {S: {w: 216, h: 128}, M: {w: 288, h: 244}, L: {w: 368, h: 320}},
    ram: {S: {w: 216, h: 128}, M: {w: 288, h: 208}, L: {w: 368, h: 304}},
    gpu: {S: {w: 216, h: 128}, M: {w: 288, h: 216}, L: {w: 368, h: 304}},
    clock: {S: {w: 216, h: 96}, M: {w: 288, h: 208}, L: {w: 368, h: 288}},
    visualizer: {S: {w: 208, h: 96}, M: {w: 328, h: 144}, L: {w: 360, h: 360}, W: {w: 560, h: 160}},
    network: {S: {w: 216, h: 128}, M: {w: 288, h: 216}, L: {w: 368, h: 296}},
};

/** Pure calculation for card background, blur, border and shadow visibility. */
export interface SurfaceParams {
    tintAlpha: number;
    blurAlpha: number;
    useBlur: boolean;
    borderAlpha: number;
    shadowAlpha: number;
    floatingText: boolean;
}

export function computeSurfaceParams(frosted: boolean, dark: boolean, bgOpacityPct: number, blurPct: number, showBorder: boolean): SurfaceParams {
    const tintAlpha = Math.min(1, Math.max(0, bgOpacityPct / 100));
    const blurFrac = frosted ? Math.min(1, Math.max(0, blurPct / 100)) : 0;
    const useBlur = frosted && blurFrac > 0.01;
    // Smooth alpha for the blurred PNG so low blur gently frosts the live wallpaper instead of forming an opaque slab.
    const blurAlpha = useBlur ? Math.min(1, Math.max(tintAlpha, Math.pow(blurFrac, 0.72) * 0.92)) : tintAlpha;
    const vis = Math.max(tintAlpha, blurFrac * 0.55);
    const borderAlpha = showBorder && vis > 0.02 ? (dark ? 0.18 : 0.65) * Math.min(1, 0.25 + vis * 0.95) : 0;
    const shadowAlpha = showBorder && vis > 0.02 ? (dark ? 0.3 : 0.16) * Math.min(1, vis * 1.15) : 0;
    const floatingText = tintAlpha < 0.24 && blurFrac < 0.3;
    return {tintAlpha, blurAlpha, useBlur, borderAlpha, shadowAlpha, floatingText};
}

export const EXPANDED_SIZE: Record<string, {w: number; h: number}> = {
    cpu: {w: 440, h: 560},
    ram: {w: 440, h: 520},
    gpu: {w: 440, h: 540},
    clock: {w: 400, h: 520},
    visualizer: {w: 400, h: 360},
    network: {w: 440, h: 580},
};

export function rgba(c: Color, alpha?: number): string {
    const a = alpha ?? c.a;
    return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a.toFixed(3)})`;
}

export function hexToColor(hex: string): Color | null {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
    if (!m || !m[1]) return null;
    // "#38e" means "#3388ee"
    const n = parseInt(m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1], 16);
    return {r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255, a: 1};
}

export function mix(a: Color, b: Color, t: number): Color {
    return {r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t};
}

/** Relative luminance (sRGB, 0..1). */
export function luminance(c: Color): number {
    const f = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

/** Rotate hue (degrees) of an sRGB colour while keeping saturation and lightness. */
export function rotateHue(c: Color, deg: number): Color {
    const max = Math.max(c.r, c.g, c.b);
    const min = Math.min(c.r, c.g, c.b);
    const l = (max + min) / 2;
    const d = max - min;
    let h = 0;
    let s = 0;
    if (d > 0) {
        s = d / (1 - Math.abs(2 * l - 1));
        if (max === c.r) h = ((c.g - c.b) / d) % 6;
        else if (max === c.g) h = (c.b - c.r) / d + 2;
        else h = (c.r - c.g) / d + 4;
        h *= 60;
    }
    return hsl((((h + deg) % 360) + 360) % 360, s, l, c.a);
}

export function hsl(h: number, s: number, l: number, a = 1): Color {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return {r: r + m, g: g + m, b: b + m, a};
}

export function lighten(c: Color, amount: number): Color {
    return mix(c, {r: 1, g: 1, b: 1, a: c.a}, amount);
}

export function darken(c: Color, amount: number): Color {
    return mix(c, {r: 0, g: 0, b: 0, a: c.a}, amount);
}

/** Libadwaita accent colours (background tone) by GNOME accent-color name. */
export const ACCENTS: Record<string, string> = {
    blue: '#3584e4',
    teal: '#2190a4',
    green: '#3a944a',
    yellow: '#c88800',
    orange: '#ed5b00',
    red: '#e62d42',
    pink: '#d56199',
    purple: '#9141ac',
    slate: '#6f8396',
};

export const STATUS = {
    dark: {warn: '#f5a524', crit: '#ff6b6b', ok: '#5bd68a'},
    light: {warn: '#b76e00', crit: '#c01c28', ok: '#26a269'},
};
