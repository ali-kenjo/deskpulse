/** Small St building blocks shared by the widgets. */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

export function lbl(text: string, cls = '', props: Partial<St.Label.ConstructorProps> = {}, ellipsize = false): St.Label {
    const l = new St.Label({text, style_class: cls, y_align: Clutter.ActorAlign.CENTER, ...props});
    l.clutter_text.ellipsize = ellipsize ? 3 : 0; // Pango.EllipsizeMode.END / NONE
    return l;
}

export function hbox(spacing = 8, props: Partial<St.BoxLayout.ConstructorProps> = {}): St.BoxLayout {
    return new St.BoxLayout({x_expand: true, ...props, style: `spacing: ${spacing}px; ${props.style ?? ''}`});
}

export function vbox(spacing = 2, props: Partial<St.BoxLayout.ConstructorProps> = {}): St.BoxLayout {
    return new St.BoxLayout({vertical: true, x_expand: true, ...props, style: `spacing: ${spacing}px; ${props.style ?? ''}`});
}

export function spacer(): St.Widget {
    return new St.Widget({x_expand: true, y_expand: true});
}

export function sep(): St.Widget {
    return new St.Widget({style_class: 'dp-sep', x_expand: true, style: 'margin: 6px 0;'});
}

export function heading(text: string): St.Label {
    return lbl(text.toUpperCase(), 'dp-heading', {x_align: Clutter.ActorAlign.START});
}

/** "Label ........ value" row. Returns the row and its value label. */
export function statRow(label: string, value = '–'): {row: St.BoxLayout; value: St.Label; label: St.Label} {
    const row = hbox(8);
    const l = lbl(label, 'dp-small dp-dim', {x_expand: true});
    const v = lbl(value, 'dp-small dp-num', {x_align: Clutter.ActorAlign.END});
    row.add_child(l);
    row.add_child(v);
    return {row, value: v, label: l};
}

/** Compact stacked micro-tile (small dim key above bold tabular value) for always-visible card sections. */
export function miniStat(label: string, value = '–'): {box: St.BoxLayout; value: St.Label; label: St.Label} {
    const box = vbox(0, {x_expand: true});
    const l = lbl(label, 'dp-stat-key', {}, true);
    const v = lbl(value, 'dp-stat-val', {}, true);
    box.add_child(l);
    box.add_child(v);
    return {box, value: v, label: l};
}

/** Compact 2-column grid of miniStat tiles separated by a subtle top rule. */
export function statGrid(entries: Array<[string, string]>): {box: St.BoxLayout; values: Record<string, St.Label>} {
    const box = vbox(4, {style_class: 'dp-section'});
    const values: Record<string, St.Label> = {};
    for (let i = 0; i < entries.length; i += 2) {
        const row = hbox(10);
        for (let j = 0; j < 2 && i + j < entries.length; j++) {
            const [key, title] = entries[i + j] as [string, string];
            const cell = miniStat(title);
            values[key] = cell.value;
            row.add_child(cell.box);
        }
        box.add_child(row);
    }
    return {box, values};
}

export function chip(text: string, kind: '' | 'warn' | 'crit' | 'good' = ''): St.Label {
    return lbl(text, `dp-chip${kind ? ` dp-chip-${kind}` : ''}`);
}

export function textButton(text: string, cb: () => void, extra = ''): St.Button {
    const b = new St.Button({label: text, style_class: `dp-button ${extra}`.trim(), reactive: true, can_focus: true, track_hover: true});
    b.connect('clicked', () => cb());
    return b;
}

export function iconButton(iconName: string, cb: () => void, size = 18): St.Button {
    const b = new St.Button({
        style_class: 'dp-icon-button',
        reactive: true,
        can_focus: true,
        track_hover: true,
        child: new St.Icon({icon_name: iconName, icon_size: size}),
    });
    b.connect('clicked', () => cb());
    return b;
}

export function appIcon(icon: string, size = 18): St.Icon {
    let gicon: Gio.Icon;
    if (icon.startsWith('/')) gicon = new Gio.FileIcon({file: Gio.File.new_for_path(icon)});
    else gicon = new Gio.ThemedIcon({names: [icon || 'application-x-executable', 'application-x-executable']});
    return new St.Icon({gicon, icon_size: size, style: 'border-radius: 5px;'});
}

/** Segmented tab strip; returns the box and a setter. */
export function tabStrip(labels: string[], onSelect: (i: number) => void, initial = 0): {box: St.BoxLayout; select: (i: number) => void} {
    const box = hbox(4, {x_expand: false});
    const tabs: St.Button[] = [];
    const select = (i: number) => {
        tabs.forEach((t, n) => (n === i ? t.add_style_class_name('dp-tab-on') : t.remove_style_class_name('dp-tab-on')));
    };
    labels.forEach((text, i) => {
        const t = new St.Button({label: text, style_class: 'dp-tab', reactive: true, track_hover: true, can_focus: true});
        t.connect('clicked', () => {
            select(i);
            onSelect(i);
        });
        tabs.push(t);
        box.add_child(t);
    });
    select(initial);
    return {box, select};
}

export interface ProcItem {
    id: string;
    name: string;
    icon: string;
    count: number;
    cpu_pct: number;
    mem: number;
    mem_kind: string;
}

/** Top-process list with app icons (used by the CPU and RAM widgets, in compact or detailed style). */
export class ProcList {
    readonly box: St.BoxLayout;
    private _rows: St.BoxLayout[] = [];
    private readonly _count: number;
    private readonly _compact: boolean;

    constructor(count = 5, compact = false) {
        this._count = count;
        this._compact = compact;
        this.box = vbox(compact ? 3 : 6);
    }

    update(items: ProcItem[], value: (p: ProcItem) => string, sub: (p: ProcItem) => string): void {
        const shown = items.slice(0, this._count);
        while (this._rows.length > shown.length) this._rows.pop()?.destroy();
        shown.forEach((p, i) => {
            let row = this._rows[i];
            if (!row) {
                row = hbox(this._compact ? 6 : 8, {y_align: Clutter.ActorAlign.CENTER});
                this._rows.push(row);
                this.box.add_child(row);
            }
            row.destroy_all_children();
            row.add_child(appIcon(p.icon, this._compact ? 14 : 20));
            if (this._compact) {
                row.add_child(lbl(p.name, 'dp-tiny', {x_expand: true}, true));
                row.add_child(lbl(value(p), 'dp-tiny dp-num dp-dim', {x_align: Clutter.ActorAlign.END}));
            } else {
                const col = vbox(0, {x_expand: true});
                col.add_child(lbl(p.name, 'dp-small', {}, true));
                col.add_child(lbl(sub(p), 'dp-tiny dp-dim'));
                row.add_child(col);
                row.add_child(lbl(value(p), 'dp-small dp-num', {x_align: Clutter.ActorAlign.END}));
            }
        });
    }
}
