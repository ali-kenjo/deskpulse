/**
 * Every use of private or internal GNOME Shell API lives in this module, so porting to a new
 * GNOME version stays a small job. Nothing else in the extension touches `Main.layoutManager._*`,
 * window-group stacking, or window-manager internals.
 */
/// <reference types="@girs/gjs/dom" />
/// <reference types="@girs/gnome-shell/ambient" />
/// <reference types="@girs/gnome-shell/extensions/global" />
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import type Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {DING_APP_ID} from './constants.js';

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface MonitorInfo {
    index: number;
    /** Connector name such as eDP-1 or HDMI-A-2 (falls back to the geometry when unknown). */
    connector: string;
    geometry: Rect;
    workArea: Rect;
    scale: number;
    primary: boolean;
}

/** All monitors with connector names and work areas (top bar and dock excluded). */
export function getMonitors(): MonitorInfo[] {
    const lm = Main.layoutManager;
    const connectors = new Map<number, string>();
    try {
        const mm = global.backend.get_monitor_manager();
        for (const m of mm.get_monitors() ?? []) {
            const c = m.get_connector();
            const idx = mm.get_monitor_for_connector(c);
            if (idx >= 0) connectors.set(idx, c);
        }
    } catch {
        // Connector names are best effort; geometry keys still work.
    }
    return lm.monitors.map(mon => {
        const wa = lm.getWorkAreaForMonitor(mon.index);
        return {
            index: mon.index,
            connector: connectors.get(mon.index) ?? `monitor-${mon.x}x${mon.y}`,
            geometry: {x: mon.x, y: mon.y, width: mon.width, height: mon.height},
            workArea: {x: wa.x, y: wa.y, width: wa.width, height: wa.height},
            scale: global.display.get_monitor_scale(mon.index),
            primary: mon.index === lm.primaryIndex,
        };
    });
}

/** Stable key of the current monitor arrangement (layouts are stored per setup). */
export function monitorSetupKey(monitors: MonitorInfo[]): string {
    return monitors
        .map(m => `${m.connector}@${m.geometry.x},${m.geometry.y}:${m.geometry.width}x${m.geometry.height}`)
        .sort()
        .join('|');
}

export function connectMonitorsChanged(cb: () => void): () => void {
    const id = Main.layoutManager.connect('monitors-changed', cb);
    const id2 = global.display.connect('workareas-changed', cb);
    return () => {
        Main.layoutManager.disconnect(id);
        global.display.disconnect(id2);
    };
}

export function stageSize(): {width: number; height: number} {
    return {width: global.stage.width, height: global.stage.height};
}

/** Window actors of the window group (global.get_window_actors() can be empty on some compositor states). */
export function windowActors(): Meta.WindowActor[] {
    return global.window_group.get_children().filter((c): c is Meta.WindowActor => c instanceof Meta.WindowActor);
}

function isDingWindow(w: Meta.Window): boolean {
    const title = w.get_title() ?? '';
    return (
        w.get_gtk_application_id() === DING_APP_ID ||
        w.get_wm_class() === DING_APP_ID ||
        title.startsWith('Desktop Icons ') ||
        title.startsWith('@!')
    );
}

/**
 * The desktop layer: one actor stacked directly above DING's desktop window (or directly above
 * the wallpaper when DING is off) and below every normal window, on every workspace.
 */
export class DesktopLayer {
    readonly actor: Clutter.Actor;
    private _signals: number[] = [];
    private _wmSignals: number[] = [];
    private _overviewIds: number[] = [];
    private _idle = 0;
    private _verify = 0;
    private _locked = false;
    private _inOverview = false;

    constructor() {
        this.actor = new Clutter.Actor({
            name: 'deskpulse-layer',
            reactive: false,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._resize();
        global.window_group.add_child(this.actor);
        this.restack();
        this._signals.push(global.display.connect('restacked', () => this._queueRestack()));
        this._signals.push(global.display.connect('window-created', () => this._queueRestack()));
        for (const sig of ['map', 'destroy', 'unminimize', 'switch-workspace']) {
            this._wmSignals.push(global.window_manager.connect(sig as never, () => this._queueRestack()));
        }
        // Hide the layer entirely in the overview and while locked (independent flags so overview hide cannot reveal on lock).
        this._inOverview = Main.overview.visible;
        this._syncVisible();
        this._overviewIds.push(Main.overview.connect('showing', () => {
            this._inOverview = true;
            this._syncVisible();
        }));
        this._overviewIds.push(Main.overview.connect('hidden', () => {
            this._inOverview = false;
            this._syncVisible();
        }));
    }

    setLocked(locked: boolean): void {
        if (locked === this._locked) return;
        this._locked = locked;
        this._syncVisible();
    }

    private _syncVisible(): void {
        this.actor.visible = !this._locked && !this._inOverview;
    }

    private _resize(): void {
        const s = stageSize();
        this.actor.set_position(0, 0);
        this.actor.set_size(s.width, s.height);
    }

    resize(): void {
        this._resize();
    }

    private _queueRestack(): void {
        if (!this._idle) {
            this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._idle = 0;
                this.restack();
                return GLib.SOURCE_REMOVE;
            });
        }
        // The compositor re-sorts its window actors a moment after "restacked" (and DING lowers
        // itself again after being raised), so check once more shortly afterwards.
        if (this._verify) GLib.source_remove(this._verify);
        this._verify = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._verify = 0;
            this.restack();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Re-place the layer directly above DING's window (or the wallpaper). */
    restack(): void {
        const group = global.window_group;
        if (this.actor.get_parent() !== group) return;
        const children = group.get_children();
        let anchor: Clutter.Actor | null = null;
        let anchorIndex = -1;
        for (const wa of windowActors()) {
            const win = wa.get_meta_window();
            if (!win || !isDingWindow(win)) continue;
            const i = children.indexOf(wa);
            if (i > anchorIndex) {
                anchor = wa;
                anchorIndex = i;
            }
        }
        anchor ??= Main.layoutManager._backgroundGroup;
        if (anchor.get_next_sibling() === this.actor) return;
        group.set_child_above_sibling(this.actor, anchor);
    }

    destroy(): void {
        if (this._idle) GLib.source_remove(this._idle);
        this._idle = 0;
        if (this._verify) GLib.source_remove(this._verify);
        this._verify = 0;
        for (const id of this._signals) global.display.disconnect(id);
        this._signals = [];
        for (const id of this._wmSignals) global.window_manager.disconnect(id);
        this._wmSignals = [];
        for (const id of this._overviewIds) Main.overview.disconnect(id);
        this._overviewIds = [];
        this.actor.destroy();
    }
}

/**
 * Watches window changes that matter for "is this rectangle fully covered by a window?"
 * (maximised or fullscreen apps hide the widgets, so animated widgets stop drawing).
 */
export class CoverageWatcher {
    private _ids: Array<[GObjectLike, number]> = [];
    private _timeout = 0;
    private _poll = 0;
    private _paused = false;
    private _active = true;
    private readonly _cb: () => void;

    constructor(cb: () => void) {
        this._cb = cb;
        this._syncPoll();
        const wm = global.window_manager;
        for (const sig of ['minimize', 'unminimize', 'size-changed', 'switch-workspace', 'map', 'destroy']) {
            this._ids.push([wm, wm.connect(sig as never, () => this._queue())]);
        }
        this._ids.push([global.display, global.display.connect('restacked', () => this._queue())]);
        this._ids.push([Main.overview, Main.overview.connect('hidden', () => this._queue())]);
    }

    /** Enable polling only while at least one animated widget is on the desktop and screen is unlocked. */
    setActive(on: boolean): void {
        if (on === this._active) return;
        this._active = on;
        this._syncPoll();
    }

    pause(): void {
        if (this._paused) return;
        this._paused = true;
        if (this._timeout) {
            GLib.source_remove(this._timeout);
            this._timeout = 0;
        }
        this._syncPoll();
    }

    resume(): void {
        if (!this._paused) return;
        this._paused = false;
        this._syncPoll();
        if (this._active) this._queue();
    }

    private _syncPoll(): void {
        const want = this._active && !this._paused;
        if (want && !this._poll) {
            // The window signals fire while a window is still closing or animating, so the answer can be stale
            // when they are handled. A visualizer that was judged "covered" would then stay stopped: look again.
            this._poll = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                this._cb();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!want && this._poll) {
            GLib.source_remove(this._poll);
            this._poll = 0;
        }
    }

    private _queue(): void {
        if (this._paused || !this._active || this._timeout) return;
        this._timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            this._timeout = 0;
            this._cb();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** True if one normal window on the active workspace fully contains `rect`. */
    static isCovered(rect: Rect): boolean {
        if (Main.overview.visible) return true;
        const ws = global.workspace_manager.get_active_workspace();
        for (const wa of windowActors()) {
            if (!wa.visible) continue;
            const w = wa.get_meta_window();
            if (!w || w.minimized || isDingWindow(w) || !w.located_on_workspace(ws)) continue;
            const t = w.get_window_type();
            if (t !== Meta.WindowType.NORMAL && t !== Meta.WindowType.DIALOG && t !== Meta.WindowType.MODAL_DIALOG) continue;
            const f = w.get_frame_rect();
            if (
                f.x <= rect.x &&
                f.y <= rect.y &&
                f.x + f.width >= rect.x + rect.width &&
                f.y + f.height >= rect.y + rect.height &&
                wa.opacity > 200
            ) {
                return true;
            }
        }
        return false;
    }

    destroy(): void {
        if (this._timeout) GLib.source_remove(this._timeout);
        this._timeout = 0;
        if (this._poll) GLib.source_remove(this._poll);
        this._poll = 0;
        for (const [obj, id] of this._ids) obj.disconnect(id);
        this._ids = [];
    }
}

interface GObjectLike {
    disconnect(id: number): void;
}

export function isOverviewVisible(): boolean {
    return Main.overview.visible;
}

export function connectOverview(onShowing: () => void, onHidden: () => void): () => void {
    const a = Main.overview.connect('showing', onShowing);
    const b = Main.overview.connect('hidden', onHidden);
    return () => {
        Main.overview.disconnect(a);
        Main.overview.disconnect(b);
    };
}

/** Session mode changes (the lock screen switches to "unlock-dialog"). */
export function isLockScreen(): boolean {
    return Main.sessionMode.currentMode === 'unlock-dialog' || Main.sessionMode.isLocked;
}

export function connectSessionMode(cb: () => void): () => void {
    const id = Main.sessionMode.connect('updated', cb);
    return () => Main.sessionMode.disconnect(id);
}

export function notify(title: string, body: string): void {
    Main.notify(title, body);
}

export function addKeybinding(name: string, settings: Gio.Settings, handler: () => void): void {
    Main.wm.addKeybinding(name, settings, Meta.KeyBindingFlags.NONE, Shell.ActionMode.NORMAL, handler);
}

export function removeKeybinding(name: string): void {
    Main.wm.removeKeybinding(name);
}

/** Reactive grab for edit mode: keep key focus on the stage so Esc/Enter reach us. */
export function grabStageKeys(handler: (event: Clutter.Event) => boolean): () => void {
    const id = global.stage.connect('key-press-event', (_s, event) => (handler(event) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE));
    return () => global.stage.disconnect(id);
}

/** Pointer position in stage coordinates. */
export function pointerPosition(): [number, number] {
    const [x, y] = global.get_pointer();
    return [x, y];
}

export function newBin(props: Partial<St.Bin.ConstructorProps> = {}): St.Bin {
    return new St.Bin(props);
}

/** Modal input grab for an expanded widget so Esc and "click outside" work. */
export function grabModal(actor: Clutter.Actor): () => void {
    const grab = Main.pushModal(actor, {actionMode: Shell.ActionMode.NORMAL});
    let released = false;
    return () => {
        if (released) return;
        released = true;
        try {
            Main.popModal(grab);
        } catch {
            // the actor was destroyed first and the shell already popped the grab
        }
    };
}

/** Pointer grab for dragging in edit mode. */
export function grabPointer(actor: Clutter.Actor): () => void {
    const grab = global.stage.grab(actor);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        grab.dismiss();
    };
}
