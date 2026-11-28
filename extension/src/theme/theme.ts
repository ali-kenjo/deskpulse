/** Theme manager: colour scheme, accent colour, palettes for both themes, live updates. */
import Gio from 'gi://Gio';
import type {Prefs} from '../settings.js';
import {ACCENTS, STATUS, hexToColor, lighten, darken, rgba, type Color} from './tokens.js';

export type TextMode = 'light' | 'dark';

export interface Palette {
    dark: boolean;
    accent: Color;
    /** accent tuned for strokes and fills on the card (lighter on dark, deeper on light) */
    accentVivid: Color;
    text: Color;
    textDim: Color;
    textFaint: Color;
    track: Color;
    ok: Color;
    warn: Color;
    crit: Color;
}

export interface CardSurface {
    /** CSS for the card actor (background, border, shadow) without any blurred image. */
    css: string;
    /** solid tint colour baked into the blurred image or used as the card background */
    tint: Color;
    tintAlpha: number;
}

export class ThemeManager {
    private readonly _prefs: Prefs;
    private readonly _iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    private readonly _bg = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    private _ids: Array<[Gio.Settings, number]> = [];
    private _listeners = new Set<(what: 'palette' | 'wallpaper') => void>();

    constructor(prefs: Prefs) {
        this._prefs = prefs;
        const watch = (s: Gio.Settings, keys: string[], what: 'palette' | 'wallpaper') => {
            for (const k of keys) this._ids.push([s, s.connect(`changed::${k}`, () => this._emit(what))]);
        };
        watch(this._iface, ['color-scheme', 'accent-color', 'enable-animations', 'text-scaling-factor'], 'palette');
        watch(this._bg, ['picture-uri', 'picture-uri-dark', 'picture-options', 'primary-color', 'secondary-color'], 'wallpaper');
        prefs.onChanged(['theme', 'accent-override', 'card-opacity', 'blur-strength'], () => this._emit('palette'));
    }

    onChanged(cb: (what: 'palette' | 'wallpaper') => void): () => void {
        this._listeners.add(cb);
        return () => this._listeners.delete(cb);
    }

    private _emit(what: 'palette' | 'wallpaper'): void {
        for (const l of [...this._listeners]) l(what);
    }

    get dark(): boolean {
        return this._iface.get_string('color-scheme') === 'prefer-dark';
    }

    get animationsEnabled(): boolean {
        return this._iface.get_boolean('enable-animations');
    }

    get textScale(): number {
        return this._iface.get_double('text-scaling-factor');
    }

    get frosted(): boolean {
        return this._prefs.theme === 'frosted';
    }

    get wallpaperUri(): string {
        return this._bg.get_string(this.dark ? 'picture-uri-dark' : 'picture-uri');
    }

    get wallpaperOptions(): string {
        return this._bg.get_string('picture-options');
    }

    get wallpaperColor(): string {
        return this._bg.get_string('primary-color');
    }

    accentBase(): Color {
        const o = hexToColor(this._prefs.str('accent-override'));
        if (o) return o;
        const name = this._iface.get_string('accent-color');
        return hexToColor(ACCENTS[name] ?? ACCENTS['blue'] ?? '#3584e4') ?? {r: 0.2, g: 0.52, b: 0.89, a: 1};
    }

    /** Palette for text drawn on a card. `mode` is the measured text colour on frosted cards. */
    palette(mode?: TextMode): Palette {
        const dark = this.dark;
        // Native cards follow the colour scheme; frosted cards follow the measured wallpaper brightness.
        const lightText = this.frosted ? (mode ? mode === 'light' : dark) : dark;
        const accent = this.accentBase();
        const vivid = lightText ? lighten(accent, 0.28) : darken(accent, 0.12);
        const st = lightText ? STATUS.dark : STATUS.light;
        const white: Color = {r: 1, g: 1, b: 1, a: 1};
        const black: Color = {r: 0.07, g: 0.07, b: 0.09, a: 1};
        const base = lightText ? white : black;
        return {
            dark: lightText,
            accent,
            accentVivid: vivid,
            text: {...base, a: lightText ? 0.96 : 0.9},
            textDim: {...base, a: lightText ? 0.66 : 0.62},
            textFaint: {...base, a: lightText ? 0.42 : 0.4},
            track: {...base, a: lightText ? 0.16 : 0.12},
            ok: hexToColor(st.ok) ?? white,
            warn: hexToColor(st.warn) ?? white,
            crit: hexToColor(st.crit) ?? white,
        };
    }

    statusColor(p: Palette, level: 'normal' | 'warn' | 'crit'): Color {
        return level === 'crit' ? p.crit : level === 'warn' ? p.warn : p.accentVivid;
    }

    /** Card surface for the active theme. */
    surface(): CardSurface {
        const dark = this.dark;
        if (this.frosted) {
            const tint: Color = dark ? {r: 0.07, g: 0.08, b: 0.11, a: 1} : {r: 0.98, g: 0.98, b: 1, a: 1};
            const alpha = this._prefs.int('card-opacity') / 100;
            return {
                tint,
                tintAlpha: alpha,
                css: [
                    `border-radius: 20px;`,
                    `border: 1px solid ${dark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.65)'};`,
                    `box-shadow: 0 8px 28px rgba(0,0,0,${dark ? 0.32 : 0.18});`,
                ].join(' '),
            };
        }
        const tint: Color = dark ? {r: 0.19, g: 0.19, b: 0.21, a: 1} : {r: 1, g: 1, b: 1, a: 1};
        return {
            tint,
            tintAlpha: 1,
            css: [
                `border-radius: 20px;`,
                `background-color: ${rgba(tint)};`,
                `border: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.09)'};`,
                `box-shadow: 0 2px 10px rgba(0,0,0,${dark ? 0.35 : 0.14});`,
            ].join(' '),
        };
    }

    destroy(): void {
        for (const [s, id] of this._ids) s.disconnect(id);
        this._ids = [];
        this._listeners.clear();
    }
}
