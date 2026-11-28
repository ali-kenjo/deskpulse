/** Locale-aware number formatting helpers (numbers and units follow the system locale). */
import GLib from 'gi://GLib';

let localeTag: string | null = null;

function locale(): string {
    if (localeTag === null) {
        const names = GLib.get_language_names();
        const first = names.find(n => n !== 'C' && n !== 'POSIX') ?? 'en-US';
        localeTag = first.split('.')[0]?.replace('_', '-') ?? 'en-US';
    }
    return localeTag;
}

const cache = new Map<string, Intl.NumberFormat>();

function nf(decimals: number): Intl.NumberFormat {
    const key = `${locale()}:${decimals}`;
    let f = cache.get(key);
    if (!f) {
        try {
            f = new Intl.NumberFormat(locale(), {minimumFractionDigits: decimals, maximumFractionDigits: decimals});
        } catch {
            f = new Intl.NumberFormat('en-US', {minimumFractionDigits: decimals, maximumFractionDigits: decimals});
        }
        cache.set(key, f);
    }
    return f;
}

export function num(v: number, decimals = 0): string {
    return Number.isFinite(v) ? nf(decimals).format(v) : '–';
}

export function pct(v: number | null | undefined, decimals = 0): string {
    return v === null || v === undefined ? '–' : `${num(v, decimals)}%`;
}

export function temp(c: number | null | undefined, unit: string): string {
    if (c === null || c === undefined) return '–';
    return unit === 'f' ? `${num(c * 9 / 5 + 32)}°F` : `${num(c)}°C`;
}

const BIN = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];

export function bytes(v: number | null | undefined, decimals = 1): string {
    if (v === null || v === undefined) return '–';
    let x = v;
    let i = 0;
    while (x >= 1024 && i < BIN.length - 1) {
        x /= 1024;
        i++;
    }
    return `${num(x, i === 0 ? 0 : decimals)} ${BIN[i] ?? 'B'}`;
}

/** Gibibytes with one decimal, the way people read RAM sizes. */
export function gib(v: number | null | undefined, decimals = 1): string {
    return v === null || v === undefined ? '–' : `${num(v / 1073741824, decimals)} GiB`;
}

export function mhz(v: number | null | undefined): string {
    if (v === null || v === undefined) return '–';
    return v >= 1000 ? `${num(v / 1000, 2)} GHz` : `${num(v)} MHz`;
}

export function watts(v: number | null | undefined): string {
    return v === null || v === undefined ? '–' : `${num(v, 1)} W`;
}

/** Network speed: bytes per second in the chosen unit family. */
export function speed(bps: number | null | undefined, units: string): {value: string; unit: string} {
    if (bps === null || bps === undefined) return {value: '–', unit: ''};
    if (units === 'bits') {
        let x = bps * 8;
        const u = ['bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s'];
        let i = 0;
        while (x >= 1000 && i < u.length - 1) {
            x /= 1000;
            i++;
        }
        return {value: num(x, x >= 100 || i === 0 ? 0 : x >= 10 ? 1 : 2), unit: u[i] ?? ''};
    }
    let x = bps;
    const u = ['B/s', 'KiB/s', 'MiB/s', 'GiB/s'];
    let i = 0;
    while (x >= 1024 && i < u.length - 1) {
        x /= 1024;
        i++;
    }
    return {value: num(x, x >= 100 || i === 0 ? 0 : x >= 10 ? 1 : 2), unit: u[i] ?? ''};
}

export function speedText(bps: number | null | undefined, units: string): string {
    const s = speed(bps, units);
    return `${s.value} ${s.unit}`.trim();
}

export function duration(seconds: number | null | undefined): string {
    if (seconds === null || seconds === undefined) return '–';
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
}

export function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}

export function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}
