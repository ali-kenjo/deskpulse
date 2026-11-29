/**
 * Pointer and edit-mode behaviour.
 *
 * Locked: a click expands a widget in place (Esc or a click outside collapses it).
 * Edit: drag from anywhere, resize handle, gear, remove, 8 px grid snapping, alignment guides,
 * an "Add widget" palette, undo and reset.
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {WIDGET_TYPES, type WidgetType} from './constants.js';
import type {LayoutManager} from './layout.js';
import {grabModal, grabPointer, type MonitorInfo} from './shellCompat.js';
import type {WidgetBase} from './widgets/base.js';
import {clamp} from './format.js';
import {normalizeAngle, shouldSwapAspect} from './viz/rotation.js';
import type {WidgetContext} from './widgets/context.js';

const SNAP_PX = 6;

interface Chrome {
    root: St.Widget;
    surface: St.Widget;
    outline: St.Widget;
    buttons: St.BoxLayout;
    leftButtons: St.BoxLayout | null;
    handle: St.Widget;
}

interface Binding {
    ids: number[];
    chrome: Chrome;
}

const TYPE_LABELS: Record<WidgetType, string> = {
    cpu: 'CPU', ram: 'RAM', gpu: 'GPU', clock: 'Time & Date', visualizer: 'Sound', network: 'Network',
};

export class EditController {
    private readonly _layout: LayoutManager;
    private readonly _ctx: WidgetContext;
    private readonly _openPrefs: (widgetId: string) => void;
    private _bindings = new Map<string, Binding>();
    private _editing = false;
    private _palette: St.BoxLayout | null = null;
    private _guides: St.Widget[] = [];
    private _release: (() => void) | null = null;
    private _expanded: WidgetBase | null = null;
    private _outside: {actor: Clutter.Actor; id: number} | null = null;
    private _idles = new Set<number>();
    private _dragging = false;
    private _cancelDrag: (() => void) | null = null;

    constructor(layout: LayoutManager, openPrefs: (widgetId: string) => void) {
        this._layout = layout;
        this._ctx = layout;
        this._openPrefs = openPrefs;
    }

    get editing(): boolean {
        return this._editing;
    }

    /** Make sure every widget has input handlers and edit chrome; drop bindings of removed widgets. */
    sync(): void {
        for (const [id, b] of [...this._bindings]) {
            if (!this._layout.widgets.has(id)) {
                this._bindings.delete(id);
                void b;
            }
        }
        for (const w of this._layout.widgets.values()) {
            if (!this._bindings.has(w.record.id)) this.attach(w);
            const b = this._bindings.get(w.record.id);
            if (b) b.chrome.root.visible = this._editing;
            w.editing = this._editing;
            w.updateReactivity();
        }
        if (this._expanded && !this._layout.widgets.has(this._expanded.record.id)) this.releaseExpanded();
    }

    private attach(w: WidgetBase): void {
        const chrome = this.makeChrome(w);
        const ids: number[] = [];
        let pressX = 0;
        let pressY = 0;
        let pressed = false;
        ids.push(w.actor.connect('button-press-event', (_a, ev: Clutter.Event) => {
            if (ev.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
            const [x, y] = ev.get_coords();
            if (this._editing) {
                // A press on the gear or the remove button belongs to that button. St.Button recognises its
                // click from this very event, so it has to travel on: starting a drag here grabs the pointer
                // and cancels the click, and the buttons would never work.
                if (this.onEditButton(chrome, x, y)) return Clutter.EVENT_PROPAGATE;
                this.startDrag(w, x, y);
                return Clutter.EVENT_STOP;
            }
            pressed = true;
            pressX = x;
            pressY = y;
            return Clutter.EVENT_PROPAGATE;
        }));
        ids.push(w.actor.connect('button-release-event', (_a, ev: Clutter.Event) => {
            if (this._editing || !pressed || ev.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
            pressed = false;
            const [x, y] = ev.get_coords();
            if (Math.hypot(x - pressX, y - pressY) > 6) return Clutter.EVENT_PROPAGATE;
            if (this._ctx.prefs.str('click-action') === 'none' && !w.expanded) return Clutter.EVENT_PROPAGATE;
            if (w.expanded) {
                // A click on the header collapses; clicks inside the details do nothing.
                const [, ay] = w.actor.get_transformed_position();
                if (y - ay < 44 * w.scale) this.collapse(w);
            } else {
                this.expand(w);
            }
            return Clutter.EVENT_STOP;
        }));
        ids.push(w.actor.connect('key-press-event', (_a, ev: Clutter.Event) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape && w.expanded) {
                this.collapse(w);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }));
        this._bindings.set(w.record.id, {ids, chrome});
        chrome.root.visible = this._editing;
    }

    /** True when the point is on any edit-chrome button (gear, remove, or visualizer rotate). */
    private onEditButton(chrome: Chrome, x: number, y: number): boolean {
        const hit = (box: St.BoxLayout | null) =>
            !!box?.get_children().some(c => {
                const [bx, by] = c.get_transformed_position();
                const [bw, bh] = c.get_transformed_size();
                return x >= bx && x <= bx + bw && y >= by && y <= by + bh;
            });
        return hit(chrome.buttons) || hit(chrome.leftButtons);
    }

    /** Run `fn` once the current event is finished (never from inside the signal of a widget it destroys). */
    private later(fn: () => void): void {
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._idles.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._idles.add(id);
    }

    // ------------------------------------------------------------ expand / collapse

    expand(w: WidgetBase): void {
        this._layout.collapseAll(w);
        this.releaseExpanded();
        w.setExpanded(true);
        this._expanded = w;
        this._release = grabModal(w.actor);
        w.actor.grab_key_focus();
        // With the modal grab active, presses outside the widget arrive here. Disconnected again on collapse.
        const id = w.actor.connect('captured-event', (_a, ev: Clutter.Event) => {
            if (ev.type() !== Clutter.EventType.BUTTON_PRESS) return Clutter.EVENT_PROPAGATE;
            const [x, y] = ev.get_coords();
            const [ax, ay] = w.actor.get_transformed_position();
            const [aw, ah] = w.actor.get_transformed_size();
            if (x < ax || y < ay || x > ax + aw || y > ay + ah) {
                this.collapse(w);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._outside = {actor: w.actor, id};
    }

    collapse(w: WidgetBase): void {
        if (w === this._expanded) this.releaseExpanded();
        w.setExpanded(false);
    }

    private releaseExpanded(): void {
        if (this._outside) {
            try {
                this._outside.actor.disconnect(this._outside.id);
            } catch {
                // the widget was destroyed first and took its handlers with it
            }
            this._outside = null;
        }
        this._release?.();
        this._release = null;
        this._expanded = null;
    }

    // ------------------------------------------------------------ chrome

    private makeChrome(w: WidgetBase): Chrome {
        const root = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true, visible: false, reactive: false});
        const surface = new St.Widget({x_expand: true, y_expand: true, reactive: true});
        const outline = new St.Widget({style_class: 'dp-edit-outline', x_expand: true, y_expand: true, reactive: false});
        const buttons = new St.BoxLayout({x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START, style: 'spacing: 6px; margin: 8px;'});
        const mkBtn = (icon: string, cb: () => void, extra = ''): St.Button => {
            const b = new St.Button({style_class: `dp-edit-button ${extra}`.trim(), reactive: true, can_focus: false, child: new St.Icon({icon_name: icon, icon_size: 14})});
            b.connect('clicked', () => cb());
            return b;
        };
        buttons.add_child(mkBtn('emblem-system-symbolic', () => this._openPrefs(w.record.id)));
        buttons.add_child(mkBtn('window-close-symbolic', () => {
            // Removing the widget destroys the very button that is emitting "clicked": wait until it is done.
            this.later(() => {
                this._layout.pushUndo();
                this._layout.removeWidget(w.record.id);
                this.sync();
            });
        }, 'dp-edit-danger'));
        // Visualizers get a top-left quick-rotate 90° button so orientation can be changed visually on desktop.
        let leftButtons: St.BoxLayout | null = null;
        if (w.record.type === 'visualizer') {
            leftButtons = new St.BoxLayout({x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START, style: 'spacing: 6px; margin: 8px;'});
            leftButtons.add_child(mkBtn('object-rotate-right-symbolic', () => {
                this.later(() => this.rotateVisualizer90(w));
            }));
        }
        const handle = new St.Widget({style_class: 'dp-edit-handle', x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END, reactive: true, style: 'margin: 6px;'});
        handle.connect('button-press-event', (_h, ev: Clutter.Event) => {
            const [x, y] = ev.get_coords();
            this.startResize(w, x, y);
            return Clutter.EVENT_STOP;
        });
        root.add_child(surface);
        root.add_child(outline);
        if (leftButtons) root.add_child(leftButtons);
        root.add_child(buttons);
        root.add_child(handle);
        w.actor.add_child(root);
        return {root, surface, outline, buttons, leftButtons, handle};
    }

    /** Rotate a sound visualizer by +90° and swap its card width/height when crossing horizontal ↔ vertical. */
    private rotateVisualizer90(w: WidgetBase): void {
        const rec = w.record;
        this._layout.pushUndo();
        const oldDeg = typeof rec.opts['rotation'] === 'number' ? rec.opts['rotation'] : 0;
        const newDeg = normalizeAngle(Math.round(oldDeg / 90) * 90 + 90);
        const opts: Record<string, unknown> = {...rec.opts, rotation: newDeg};
        const copy = {...rec, opts};
        const isHalo = copy.opts['design'] === 'halo';
        const isEdge = copy.opts['design'] === 'aurora' && copy.opts['variant'] === 'edge';
        if (isEdge) {
            const edges = ['bottom', 'left', 'top', 'right'];
            const idx = edges.indexOf(String(copy.opts['edge'] ?? 'bottom'));
            copy.opts['edge'] = edges[(idx + 1) % 4];
        } else if (!isHalo && shouldSwapAspect(oldDeg, newDeg)) {
            const mon = this._layout.monitorFor(copy);
            const s = w.scale;
            let nw = copy.h;
            let nh = copy.w;
            if (mon) {
                nw = clamp(nw, 96, Math.round(mon.workArea.width / s));
                nh = clamp(nh, 96, Math.round(mon.workArea.height / s));
                copy.x = clamp(copy.x, 0, Math.max(0, Math.round(mon.workArea.width - nw * s)));
                copy.y = clamp(copy.y, 0, Math.max(0, Math.round(mon.workArea.height - nh * s)));
            }
            copy.w = nw;
            copy.h = nh;
        }
        this._layout.removeWidget(rec.id, false);
        this._layout.addWidget(copy);
        this._layout.saveLayout();
        this.sync();
    }

    // ------------------------------------------------------------ edit mode

    setEditMode(on: boolean): void {
        if (on === this._editing) return;
        this._editing = on;
        if (on) {
            this._layout.collapseAll();
            this.releaseExpanded();
            this.showPalette();
        } else {
            this._cancelDrag?.();
            this.hidePalette();
            this.clearGuides();
            this._layout.flush();
        }
        this.sync();
    }

    private showPalette(): void {
        this.hidePalette();
        const mon = this._layout.primary();
        if (!mon) return;
        const p = new St.BoxLayout({style_class: 'dp-palette', reactive: true});
        p.add_child(new St.Label({text: this._ctx._('Edit widgets'), style_class: 'dp-palette-title', y_align: Clutter.ActorAlign.CENTER}));
        for (const t of WIDGET_TYPES) {
            const b = new St.Button({label: `+ ${this._ctx._(TYPE_LABELS[t])}`, style_class: 'dp-button', reactive: true, can_focus: false});
            b.connect('clicked', () => {
                this._layout.addNew(t);
                this.sync();
            });
            p.add_child(b);
        }
        const undo = new St.Button({label: this._ctx._('Undo'), style_class: 'dp-button', reactive: true, can_focus: false});
        undo.connect('clicked', () => {
            this._layout.undo();
            this.sync();
        });
        const reset = new St.Button({label: this._ctx._('Reset layout'), style_class: 'dp-button', reactive: true, can_focus: false});
        reset.connect('clicked', () => {
            this._layout.resetLayout();
            this.sync();
        });
        const done = new St.Button({label: this._ctx._('Done'), style_class: 'dp-button dp-primary', reactive: true, can_focus: false});
        done.connect('clicked', () => this._ctx.prefs.setBool('edit-mode', false));
        p.add_child(undo);
        p.add_child(reset);
        p.add_child(done);
        this._layout.layer.actor.add_child(p);
        // Position after the first allocation so it is centred at the top of the work area.
        const place = () => {
            const [w] = p.get_size();
            p.set_position(Math.round(mon.workArea.x + (mon.workArea.width - w) / 2), mon.workArea.y + 16);
        };
        p.connect('notify::width', place);
        place();
        this._palette = p;
    }

    private hidePalette(): void {
        this._palette?.destroy();
        this._palette = null;
    }

    // ------------------------------------------------------------ dragging

    private guide(vertical: boolean, pos: number, mon: MonitorInfo): void {
        let g = this._guides.find(x => !x.visible);
        if (!g) {
            g = new St.Widget({style_class: 'dp-guide', reactive: false, visible: false});
            this._layout.layer.actor.add_child(g);
            this._guides.push(g);
        }
        if (vertical) {
            g.set_position(mon.workArea.x + pos, mon.workArea.y);
            g.set_size(1, mon.workArea.height);
        } else {
            g.set_position(mon.workArea.x, mon.workArea.y + pos);
            g.set_size(mon.workArea.width, 1);
        }
        g.show();
    }

    private clearGuides(): void {
        for (const g of this._guides) g.hide();
    }

    private others(self: WidgetBase): WidgetBase[] {
        return [...this._layout.widgets.values()].filter(x => x !== self && x.record.monitor === self.record.monitor);
    }

    private startDrag(w: WidgetBase, px: number, py: number): void {
        if (this._dragging) return;
        this._dragging = true;
        this._layout.pushUndo();
        this._layout.raise(w.actor);
        const rec = w.record;
        const startMon = this._layout.monitorFor(rec);
        // Where inside the widget the pointer took hold: the widget keeps that spot under the pointer,
        // on whichever monitor the pointer is.
        const offX = px - (startMon?.workArea.x ?? 0) - rec.x;
        const offY = py - (startMon?.workArea.y ?? 0) - rec.y;
        const release = grabPointer(w.actor);
        let moved = false;
        const motion = w.actor.connect('motion-event', (_a, ev: Clutter.Event) => {
            const [cx, cy] = ev.get_coords();
            if (!moved && Math.hypot(cx - px, cy - py) < 3) return Clutter.EVENT_STOP;
            moved = true;
            // Which monitor is the pointer on? In a gap between monitors the widget stays on its monitor.
            const under = this._layout.monitors.find(m => cx >= m.geometry.x && cx < m.geometry.x + m.geometry.width && cy >= m.geometry.y && cy < m.geometry.y + m.geometry.height);
            if (under && under.connector !== rec.monitor) rec.monitor = under.connector;
            const mon = this._layout.monitorFor(rec);
            if (!mon) return Clutter.EVENT_STOP;
            const fp = w.footprint();
            const snapped = this.snap(w, mon, cx - offX - mon.workArea.x, cy - offY - mon.workArea.y, fp.w, fp.h);
            rec.x = clamp(snapped.x, 0, Math.max(0, mon.workArea.width - fp.w));
            rec.y = clamp(snapped.y, 0, Math.max(0, mon.workArea.height - fp.h));
            w.applyGeometry();
            return Clutter.EVENT_STOP;
        });
        const finish = (commit: boolean) => {
            if (!this._dragging) return;
            this._cancelDrag = null;
            this._dragging = false;
            try {
                w.actor.disconnect(motion);
                w.actor.disconnect(up);
            } catch {
                // actor already destroyed
            }
            release();
            this.clearGuides();
            if (commit) {
                w.requestBackdrop();
                this._layout.saveLayout();
            }
        };
        const up = w.actor.connect('button-release-event', () => {
            finish(true);
            return Clutter.EVENT_STOP;
        });
        this._cancelDrag = () => finish(false);
    }

    /** Grid snapping plus alignment guides to the work area and to other widgets. */
    private snap(w: WidgetBase, mon: MonitorInfo, x: number, y: number, fw: number, fh: number): {x: number; y: number} {
        this.clearGuides();
        const grid = Math.max(2, this._ctx.prefs.gridSize);
        const xs: number[] = [0, mon.workArea.width - fw, (mon.workArea.width - fw) / 2];
        const ys: number[] = [0, mon.workArea.height - fh, (mon.workArea.height - fh) / 2];
        for (const o of this.others(w)) {
            const f = o.footprint();
            xs.push(o.record.x, o.record.x + f.w - fw, o.record.x + f.w, o.record.x - fw, o.record.x + (f.w - fw) / 2);
            ys.push(o.record.y, o.record.y + f.h - fh, o.record.y + f.h, o.record.y - fh, o.record.y + (f.h - fh) / 2);
        }
        const pick = (v: number, targets: number[]): {v: number; hit: boolean} => {
            let best = v;
            let bd = SNAP_PX + 1;
            for (const t of targets) {
                const d = Math.abs(t - v);
                if (d < bd) {
                    bd = d;
                    best = t;
                }
            }
            return bd <= SNAP_PX ? {v: best, hit: true} : {v: Math.round(v / grid) * grid, hit: false};
        };
        const sx = pick(x, xs);
        const sy = pick(y, ys);
        if (sx.hit) {
            this.guide(true, sx.v, mon);
            this.guide(true, sx.v + fw, mon);
        }
        if (sy.hit) {
            this.guide(false, sy.v, mon);
            this.guide(false, sy.v + fh, mon);
        }
        return {x: sx.v, y: sy.v};
    }

    private startResize(w: WidgetBase, px: number, py: number): void {
        if (this._dragging) return;
        this._dragging = true;
        this._layout.pushUndo();
        const rec = w.record;
        const startW = rec.w;
        const startH = rec.h;
        const s = w.scale;
        const grid = Math.max(2, this._ctx.prefs.gridSize);
        const release = grabPointer(w.actor);
        const motion = w.actor.connect('motion-event', (_a, ev: Clutter.Event) => {
            const [cx, cy] = ev.get_coords();
            const mon = this._layout.monitorFor(rec);
            let nw = startW + (cx - px) / s;
            let nh = startH + (cy - py) / s;
            if (mon) {
                nw = Math.min(nw, (mon.workArea.width - rec.x) / s);
                nh = Math.min(nh, (mon.workArea.height - rec.y) / s);
            }
            // Snap the on-screen right/bottom edge to the grid.
            nw = (Math.round((rec.x + nw * s) / grid) * grid - rec.x) / s;
            nh = (Math.round((rec.y + nh * s) / grid) * grid - rec.y) / s;
            rec.w = Math.max(120, Math.round(nw));
            rec.h = Math.max(72, Math.round(nh));
            w.applyGeometry();
            return Clutter.EVENT_STOP;
        });
        const finish = (commit: boolean) => {
            if (!this._dragging) return;
            this._cancelDrag = null;
            this._dragging = false;
            try {
                w.actor.disconnect(motion);
                w.actor.disconnect(up);
            } catch {
                // actor already destroyed
            }
            release();
            if (commit) {
                this._layout.saveLayout();
                // The content adapts to the new size (graphs appear, layouts switch): rebuild the widget
                // after the current signal finishes so w.actor is never destroyed mid-handler.
                const copy = {...rec, opts: {...rec.opts}};
                this.later(() => {
                    if (!this._layout.widgets.has(rec.id)) return;
                    this._layout.removeWidget(rec.id, false);
                    this._layout.addWidget(copy);
                    this.sync();
                });
            }
        };
        const up = w.actor.connect('button-release-event', () => {
            finish(true);
            return Clutter.EVENT_STOP;
        });
        this._cancelDrag = () => finish(false);
    }

    destroy(): void {
        this._cancelDrag?.();
        for (const id of this._idles) GLib.source_remove(id);
        this._idles.clear();
        this.releaseExpanded();
        this.hidePalette();
        for (const g of this._guides) g.destroy();
        this._guides = [];
        for (const [id, b] of this._bindings) {
            const w = this._layout.widgets.get(id);
            if (w) for (const s of b.ids) w.actor.disconnect(s);
            b.chrome.root.destroy();
        }
        this._bindings.clear();
    }
}
