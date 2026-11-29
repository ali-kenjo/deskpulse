/** RAM widget: usage, stacked used/cache/free bar, swap, history; memory modules in the expanded view. */
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import type {Json} from '../daemonClient.js';
import {capsule, lineGraph, roundRect, setColor, stackedBar} from '../draw.js';
import * as F from '../format.js';
import {Series} from '../series.js';
import type {WidgetRecord} from '../settings.js';
import {WidgetBase, level} from './base.js';
import type {WidgetContext} from './context.js';
import {chip, hbox, heading, lbl, ProcList, statRow, textButton, vbox, type ProcItem} from './kit.js';
import {limitsFor} from './thresholds.js';

export class RamWidget extends WidgetBase {
    private _used = new Series();
    private _data: Json = {};
    private _procs = new ProcList(5);
    private _usedLabel!: St.Label;
    private _ofLabel!: St.Label;
    private _swapLabel!: St.Label;
    private _stats: Record<string, St.Label> = {};
    private _hwBox!: St.BoxLayout;
    private _slotMap!: St.DrawingArea;
    private _hwButtonMsg: St.Label | null = null;
    private _usableRow: St.Label | null = null;
    private _hw: Json | null = null;

    constructor(ctx: WidgetContext, rec: WidgetRecord) {
        super(ctx, rec);
    }

    get title(): string {
        return this.ctx._('Memory');
    }

    topics(): string[] {
        return ['ram'];
    }

    protected override expandedTopics(): string[] {
        return ['ram'];
    }

    protected override historySeries(): Array<[string, Series]> {
        return [['ram.used_pct', this._used]];
    }

    private get limits() {
        return limitsFor(this.ctx.prefs, 'ram_pct', null, this.record.opts);
    }

    protected buildCompact(box: St.BoxLayout): void {
        const top = hbox(6, {y_align: Clutter.ActorAlign.END, style: 'spacing: 6px; margin-top: 2px;'});
        this._usedLabel = lbl('–', 'dp-big-s');
        this._ofLabel = lbl('', 'dp-small dp-dim', {y_align: Clutter.ActorAlign.END, style: 'padding-bottom: 4px;'});
        top.add_child(this._usedLabel);
        top.add_child(this._ofLabel);
        box.add_child(top);
        const stack = this.canvas(8, (cr, w, h) => {
            const d = this._data;
            const total = (d['total'] as number) || 1;
            const used = ((d['used'] as number) ?? 0) - 0;
            const cache = Math.min(((d['cached'] as number) ?? 0) + ((d['buffers'] as number) ?? 0), total - used);
            const lv = level(d['used_pct'] as number, this.limits.warn, this.limits.crit);
            stackedBar(cr, 0, 0, w, h, [
                {frac: used / total, color: this.color(lv)},
                {frac: cache / total, color: {...this.palette.accentVivid, a: 0.38}},
            ], this.palette.track);
        });
        stack.style = 'margin-top: 6px;';
        box.add_child(stack);
        if (this.show('swap')) {
            this._swapLabel = lbl('', 'dp-tiny dp-dim', {style: 'margin-top: 4px;'});
            box.add_child(this._swapLabel);
        } else {
            this._swapLabel = lbl('', 'dp-tiny');
        }
        if (this.record.h >= 150 && this.show('graph')) {
            const g = this.canvas(34, (cr, w, h) => {
                const n = Math.max(20, Math.floor(w / 3));
                lineGraph(cr, this._used.resample(this.graphWindow, n, Date.now()), 0, 0, w, h, {min: 0, max: 100, color: this.palette.accentVivid});
            });
            g.style = 'margin-top: 6px;';
            box.add_child(g);
        }
    }

    protected buildDetail(box: St.BoxLayout): void {
        box.add_child(heading(this.ctx._('Memory')));
        const stat = (key: string, label: string) => {
            const r = statRow(label);
            this._stats[key] = r.value;
            box.add_child(r.row);
        };
        stat('available', this.ctx._('Available'));
        stat('cache', this.ctx._('Buffers / cache'));
        stat('shared', this.ctx._('Shared'));
        stat('swap', this.ctx._('Swap'));
        stat('zram', this.ctx._('zram'));
        stat('zswap', this.ctx._('zswap'));
        stat('psi', this.ctx._('Memory pressure (10 s)'));

        box.add_child(heading(this.ctx._('Top processes')));
        box.add_child(this._procs.box);

        box.add_child(heading(this.ctx._('Memory modules')));
        this._slotMap = this.canvas(74, (cr, w, h) => this.drawSlotMap(cr, w, h));
        box.add_child(this._slotMap);
        this._hwBox = vbox(3, {style: 'margin-top: 6px;'});
        box.add_child(this._hwBox);
        this.onStaticInfo();
    }

    private drawSlotMap(cr: import('../draw.js').Ctx, w: number, h: number): void {
        const slots = ((this._hw?.['slots'] as Json[] | undefined) ?? []);
        if (!slots.length) return;
        const n = Math.min(slots.length, 4);
        const gap = 8;
        const sw = (w - gap * (n - 1)) / n;
        slots.slice(0, 4).forEach((s, i) => {
            const x = i * (sw + gap);
            const pop = !!s['populated'];
            roundRect(cr, x, 0, sw, h - 18, 8);
            if (pop) {
                setColor(cr, this.palette.accentVivid, 0.9);
                cr.fill();
                setColor(cr, {r: 0, g: 0, b: 0, a: 1}, this.palette.dark ? 0.55 : 0.0);
                // contact strip
                cr.rectangle(x + 10, h - 18 - 6, sw - 20, 3);
                setColor(cr, this.palette.dark ? {r: 0, g: 0, b: 0, a: 0.4} : {r: 1, g: 1, b: 1, a: 0.6});
                cr.fill();
            } else {
                setColor(cr, this.palette.track);
                cr.setDash([4, 4], 0);
                cr.setLineWidth(1.5);
                roundRect(cr, x + 0.75, 0.75, sw - 1.5, h - 18 - 1.5, 8);
                cr.stroke();
                cr.setDash([], 0);
            }
            // size text inside, locator below
            this.drawText(cr, pop ? F.gib(s['size'] as number, 0) : this.ctx._('Empty'), x + sw / 2, (h - 18) / 2 + 4, 11, pop ? (this.palette.dark ? {r: 0.05, g: 0.05, b: 0.08, a: 1} : {r: 1, g: 1, b: 1, a: 1}) : this.palette.textDim, true);
            this.drawText(cr, String(s['locator'] ?? ''), x + sw / 2, h - 4, 9, this.palette.textDim, true);
        });
        void capsule;
    }

    private drawText(cr: import('../draw.js').Ctx, text: string, x: number, y: number, size: number, c: import('../theme/tokens.js').Color, center: boolean): void {
        cr.selectFontFace('sans-serif', 0, 1);
        cr.setFontSize(size);
        setColor(cr, c);
        const ext = cr.textExtents(text);
        const maxW = 140;
        const t = ext.width > maxW ? `${text.slice(0, 16)}…` : text;
        const e2 = cr.textExtents(t);
        cr.moveTo(center ? x - e2.width / 2 : x, y);
        cr.showText(t);
    }

    override onStaticInfo(): void {
        const hw = this.ctx.statics()['ram_hardware'] as Json | undefined;
        if (!hw || !this._hwBox) return;
        this._hw = hw;
        this._hwBox.destroy_all_children();
        this._hwButtonMsg = null;
        this._usableRow = null;
        if (!hw['available']) {
            this._hwBox.add_child(lbl(String(hw['reason'] ?? this.ctx._('Not available')), 'dp-small dp-dim', {x_expand: true}));
            this._hwBox.add_child(lbl(String(hw['hint'] ?? ''), 'dp-tiny dp-faint'));
            const msg = lbl('', 'dp-tiny dp-dim');
            this._hwButtonMsg = msg;
            this._hwBox.add_child(textButton(this.ctx._('Read memory details'), () => void this.readDetails(), ''));
            this._hwBox.add_child(msg);
            this._slotMap?.queue_repaint();
            return;
        }
        const mode = hw['channel_mode'] as string | null;
        const add = (k: string, v: string) => this._hwBox.add_child(statRow(k, v).row);
        // "Usable" is the live MemTotal, which only arrives with the first snapshot: the value is kept up to date there.
        const usable = statRow(this.ctx._('Installed / usable'));
        this._usableRow = usable.value;
        this._hwBox.add_child(usable.row);
        this.refreshUsable();
        if (hw['max_capacity']) add(this.ctx._('Board maximum'), F.gib(hw['max_capacity'] as number, 0));
        if (mode) add(this.ctx._('Channel mode'), `${mode} (${this.ctx._('worked out from')} ${hw['channel_mode_basis']})`);
        for (const s of (hw['slots'] as Json[]) ?? []) {
            if (!s['populated']) continue;
            this._hwBox.add_child(lbl(String(s['locator']), 'dp-heading', {style: 'padding-top: 8px;'}));
            add(this.ctx._('Size / type'), `${F.gib(s['size'] as number, 0)} ${s['type']} ${s['form_factor']}`);
            add(this.ctx._('Speed (rated / running)'), `${s['rated_mts'] ?? '–'} / ${s['configured_mts'] ?? '–'} MT/s`);
            add(this.ctx._('Maker / part'), `${s['manufacturer']} ${s['part_number']}`);
            add(this.ctx._('Rank / voltage'), `${s['rank'] ?? '–'} / ${s['voltage_v'] !== null && s['voltage_v'] !== undefined ? `${s['voltage_v']} V` : '–'}`);
            if (s['serial']) add(this.ctx._('Serial'), this.privacy(String(s['serial'])));
        }
        this._slotMap?.queue_repaint();
    }

    private refreshUsable(): void {
        const installed = this._hw?.['installed_bytes'] as number | undefined;
        const total = this._data['total'] as number | undefined;
        if (this._usableRow && installed !== undefined) this._usableRow.text = `${F.gib(installed)} / ${total ? F.gib(total) : '–'}`;
    }

    private async readDetails(): Promise<void> {
        if (this._hwButtonMsg) this._hwButtonMsg.text = this.ctx._('Waiting for authentication…');
        try {
            const r = await this.ctx.client.runPrivilegedSetup('read-memory-details');
            if (this._hwButtonMsg) this._hwButtonMsg.text = String(r['message'] ?? '');
        } catch (e) {
            if (this._hwButtonMsg) this._hwButtonMsg.text = e instanceof Error ? e.message : String(e);
        }
    }

    onSnapshot(d: Json): void {
        const r = d['ram'] as Json | undefined;
        if (r) {
            this._data = r;
            this._used.push((d['ts'] as number | undefined) ?? Date.now(), r['used_pct'] as number);
            const lv = level(r['used_pct'] as number, this.limits.warn, this.limits.crit);
            this._usedLabel.text = F.gib(r['used'] as number, 1);
            this.setLevelClass(this._usedLabel, lv);
            this._ofLabel.text = `${this.ctx._('of')} ${F.gib(r['total'] as number, 1)} · ${F.pct(r['used_pct'] as number, 0)}`;
            const st = r['swap_total'] as number;
            this._swapLabel.text = st > 0 ? `${this.ctx._('Swap')} ${F.gib(r['swap_used'] as number, 1)} / ${F.gib(st, 1)}` : this.ctx._('No swap');
            if (this.expanded) this.updateDetail(r);
            this.repaintAll();
        }
        const p = d['procs'] as Json | undefined;
        if (p && this.expanded) this.updateProcs(p);
    }

    private updateDetail(r: Json): void {
        const set = (k: string, v: string) => {
            const l = this._stats[k];
            if (l) l.text = v;
        };
        set('available', F.gib(r['available'] as number));
        set('cache', `${F.gib(r['buffers'] as number)} / ${F.gib(r['cached'] as number)}`);
        set('shared', F.gib(r['shared'] as number));
        const st = r['swap_total'] as number;
        set('swap', st > 0 ? `${F.gib(r['swap_used'] as number)} / ${F.gib(st)}` : this.ctx._('None'));
        const z = (r['zram'] as Json[]) ?? [];
        set('zram', z.length ? z.map(x => F.bytes(x['used'] as number | null)).join(', ') : this.ctx._('Not present'));
        const zs = r['zswap'] as Json | undefined;
        set('zswap', zs?.['enabled'] ? F.bytes(zs['stored'] as number) : this.ctx._('Off'));
        const psi = (r['psi'] as Json | null)?.['some'] as Json | undefined;
        set('psi', psi ? `${F.num(psi['avg10'] as number, 2)}%` : this.ctx._('Not available'));
        this.refreshUsable();
        if (this._hw && (this._hw['installed_bytes'] as number) > 0 && this._hwBox.get_n_children() < 2) this.onStaticInfo();
    }

    private updateProcs(p: Json): void {
        const list = (p['mem'] as ProcItem[]) ?? [];
        this._procs.update(list, x => F.bytes(x.mem, 0), x => (x.count > 1 ? `${x.count} ${this.ctx._('processes')}` : this.ctx._('1 process')));
    }

    protected override onExpandedChanged(): void {
        if (this.expanded) this.updateDetail(this._data);
    }

    protected override refreshAll(): void {
        this.repaintAll();
        void chip;
    }
}
