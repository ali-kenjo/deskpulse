/**
 * Pointer and edit-mode behaviour.
 *
 * Locked: a click expands a widget in place (Esc or a click outside collapses it).
 * Edit: drag from anywhere, resize handle, gear, remove, 8 px grid snapping, alignment guides,
 * an "Add widget" palette, undo and reset.
 */
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import {WIDGET_TYPES, type WidgetType} from './constants.js';
import type {LayoutManager} from './layout.js';
import {grabModal, grabPointer, type MonitorInfo} from './shellCompat.js';
import type {WidgetBase} from './widgets/base.js';
import {clamp} from './format.js';
import type {WidgetContext} from './widgets/context.js';

const SNAP_PX = 6;

interface Chrome {
    root: St.Widget;
    surface: St.Widget;
    outline: St.Widget;
    buttons: St.BoxLayout;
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
    private _dragging = false;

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

    // ------------------------------------------------------------ expand / collapse

    expand(w: WidgetBase): void {
        this._layout.collapseAll(w);
        this.releaseExpanded();
        w.setExpanded(true);
        this._expanded = w;
        this._release = grabModal(w.actor);
        w.actor.grab_key_focus();
        // With the modal grab active, presses outside the widget arrive here.
        const outside = w.actor.connect('captured-event', (_a, ev: Clutter.Event) => {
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
        const b = this._bindings.get(w.record.id);
        b?.ids.push(outside);
    }

    collapse(w: WidgetBase): void {
        if (w === this._expanded) this.releaseExpanded();
        w.setExpanded(false);
    }

    private releaseExpanded(): void {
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
            this._layout.pushUndo();
            this._layout.removeWidget(w.record.id);
            this.sync();
        }, 'dp-edit-danger'));
        const handle = new St.Widget({style_class: 'dp-edit-handle', x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END, reactive: true, style: 'margin: 6px;'});
        handle.connect('button-press-event', (_h, ev: Clutter.Event) => {
            const [x, y] = ev.get_coords();
            this.startResize(w, x, y);
            return Clutter.EVENT_STOP;
        });
        root.add_child(surface);
        root.add_child(outline);
        root.add_child(buttons);
        root.add_child(handle);
        w.actor.add_child(root);
        return {root, surface, outline, buttons, handle};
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
        const startX = rec.x;
        const startY = rec.y;
        const startMon = this._layout.monitorFor(rec);
        const release = grabPointer(w.actor);
        let moved = false;
        const motion = w.actor.connect('motion-event', (_a, ev: Clutter.Event) => {
            const [cx, cy] = ev.get_coords();
            if (!moved && Math.hypot(cx - px, cy - py) < 3) return Clutter.EVENT_STOP;
            moved = true;
            // Which monitor is the pointer on?
            const under = this._layout.monitors.find(m => cx >= m.geometry.x && cx < m.geometry.x + m.geometry.width && cy >= m.geometry.y && cy < m.geometry.y + m.geometry.height);
            if (under && startMon && under.connector !== rec.monitor) {
                const cur = this._layout.monitorFor(rec);
                if (cur) {
                    const absX = cur.workArea.x + rec.x;
                    const absY = cur.workArea.y + rec.y;
                    rec.monitor = under.connector;
                    rec.x = absX - under.workArea.x;
                    rec.y = absY - under.workArea.y;
                }
            }
            const mon = this._layout.monitorFor(rec);
            if (!mon || !startMon) return Clutter.EVENT_STOP;
            const dx = cx - px;
            const dy = cy - py;
            const base = under && under.connector !== startMon.connector ? {x: rec.x, y: rec.y} : {x: startX + dx, y: startY + dy};
            const fp = w.footprint();
            const snapped = this.snap(w, mon, base.x, base.y, fp.w, fp.h);
            rec.x = clamp(snapped.x, 0, Math.max(0, mon.workArea.width - fp.w));
            rec.y = clamp(snapped.y, 0, Math.max(0, mon.workArea.height - fp.h));
            w.applyGeometry();
            return Clutter.EVENT_STOP;
        });
        const up = w.actor.connect('button-release-event', () => {
            w.actor.disconnect(motion);
            w.actor.disconnect(up);
            release();
            this._dragging = false;
            this.clearGuides();
            w.requestBackdrop();
            this._layout.saveLayout();
            return Clutter.EVENT_STOP;
        });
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
        const up = w.actor.connect('button-release-event', () => {
            w.actor.disconnect(motion);
            w.actor.disconnect(up);
            release();
            this._dragging = false;
            this._layout.saveLayout();
            // The content adapts to the new size (graphs appear, layouts switch): rebuild the widget.
            const copy = {...rec, opts: {...rec.opts}};
            this._layout.removeWidget(rec.id, false);
            this._layout.addWidget(copy);
            this.sync();
            return Clutter.EVENT_STOP;
        });
    }

    destroy(): void {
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
