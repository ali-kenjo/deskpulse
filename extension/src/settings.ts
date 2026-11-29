/** Typed access to the extension's GSettings plus helpers for the per-widget JSON layout. */
import Gio from 'gi://Gio';
import {WIDGET_TYPES, type WidgetType} from './constants.js';

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type SizePreset = 'S' | 'M' | 'L' | 'W';

/** One widget instance as saved in the layout. Positions are relative to the monitor's work area. */
export interface WidgetRecord {
    id: string;
    type: WidgetType;
    /** connector name of the monitor the widget belongs to */
    monitor: string;
    x: number;
    y: number;
    w: number;
    h: number;
    size: SizePreset;
    /** per-widget options (fields shown, graph window, thresholds, visualizer design …) */
    opts: Record<string, unknown>;
}

export interface LayoutFile {
    version: 1;
    /** keyed by monitor setup key */
    setups: Record<string, WidgetRecord[]>;
    /** the setup that was active last, used as the template for an unseen setup */
    last?: string;
}

export function isWidgetType(v: unknown): v is WidgetType {
    return typeof v === 'string' && (WIDGET_TYPES as readonly string[]).includes(v);
}

export class Prefs {
    readonly gs: Gio.Settings;
    private _ids: number[] = [];

    constructor(gs: Gio.Settings) {
        this.gs = gs;
    }

    str(key: string): string {
        return this.gs.get_string(key);
    }
    int(key: string): number {
        return this.gs.get_int(key);
    }
    bool(key: string): boolean {
        return this.gs.get_boolean(key);
    }
    dbl(key: string): number {
        return this.gs.get_double(key);
    }
    setStr(key: string, v: string): void {
        this.gs.set_string(key, v);
    }
    setInt(key: string, v: number): void {
        this.gs.set_int(key, v);
    }
    setBool(key: string, v: boolean): void {
        this.gs.set_boolean(key, v);
    }

    get theme(): 'frosted' | 'native' {
        return this.str('theme') === 'native' ? 'native' : 'frosted';
    }
    get scale(): number {
        return this.int('scale') / 100;
    }
    get tempUnit(): string {
        return this.str('temperature-unit');
    }
    get netUnits(): string {
        return this.str('network-units');
    }
    get privacy(): boolean {
        return this.bool('privacy-mode');
    }
    get gridSize(): number {
        return this.int('grid-size');
    }

    onChanged(keys: string[], cb: (key: string) => void): void {
        for (const k of keys) this._ids.push(this.gs.connect(`changed::${k}`, () => cb(k)));
    }

    destroy(): void {
        for (const id of this._ids) this.gs.disconnect(id);
        this._ids = [];
    }

    readLayout(): LayoutFile {
        const raw = this.str('layout-json');
        if (raw) {
            try {
                const parsed = JSON.parse(raw) as LayoutFile;
                if (parsed && parsed.version === 1 && typeof parsed.setups === 'object') {
                    for (const list of Object.values(parsed.setups)) {
                        for (let i = list.length - 1; i >= 0; i--) {
                            const w = list[i];
                            if (!w || !isWidgetType(w.type)) list.splice(i, 1);
                        }
                    }
                    return parsed;
                }
            } catch {
                // fall through to an empty layout
            }
        }
        return {version: 1, setups: {}};
    }

    writeLayout(l: LayoutFile): void {
        this.setStr('layout-json', JSON.stringify(l));
    }
}

/** Typed option getters for a widget record (with defaults). */
export function optNum(o: Record<string, unknown>, k: string, d: number): number {
    const v = o[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : d;
}
export function optStr(o: Record<string, unknown>, k: string, d: string): string {
    const v = o[k];
    return typeof v === 'string' ? v : d;
}
export function optBool(o: Record<string, unknown>, k: string, d: boolean): boolean {
    const v = o[k];
    return typeof v === 'boolean' ? v : d;
}
