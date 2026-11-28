/** CPU widget: usage ring, temperature, clock and a history graph; details in the expanded view. */
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import type {Json} from '../daemonClient.js';
import {ring, lineGraph, bar, stackedBar, setColor} from '../draw.js';
import * as F from '../format.js';
import {Series} from '../series.js';
import type {WidgetRecord} from '../settings.js';
import {WidgetBase, level} from './base.js';
import type {WidgetContext} from './context.js';
import {chip, heading, hbox, lbl, ProcList, sep, statRow, vbox, type ProcItem} from './kit.js';
import {limitsFor} from './thresholds.js';

export class CpuWidget extends WidgetBase {
    private _usage = new Series();
    private _temp = new Series();
    private _data: Json = {};
    private _procs: Json = {};
    private _usageLabel!: St.Label;
    private _infoLabel!: St.Label;
    private _tempChip: St.Label | null = null;
    private _throttle: St.Label | null = null;
    private _split!: St.DrawingArea;
    private _splitLegend!: St.Label;
    private _threadRows: Array<{bar: St.DrawingArea; pct: St.Label; mhz: St.Label; temp: St.Label; frac: number}> = [];
    private _threadBox!: St.BoxLayout;
    private _stats: Record<string, St.Label> = {};
    private _procList = new ProcList(5);
    private _staticBox!: St.BoxLayout;
    private _staticBuilt = false;

    constructor(ctx: WidgetContext, rec: WidgetRecord) {
        super(ctx, rec);
    }

    get title(): string {
        return this.ctx._('CPU');
    }

    topics(): string[] {
        return ['cpu'];
    }

    protected override historySeries(): Array<[string, Series]> {
        return [['cpu.usage', this._usage], ['cpu.temp', this._temp]];
    }

    private get limits() {
        const crit = (this.ctx.statics()['cpu'] as Json | undefined)?.['power_limits'] ? null : null;
        void crit;
        return {
            temp: limitsFor(this.ctx.prefs, 'cpu_temp', this._data['temp_crit'] as number | null | undefined, this.record.opts),
            usage: limitsFor(this.ctx.prefs, 'cpu_high', null, this.record.opts),
        };
    }

    protected buildCompact(box: St.BoxLayout): void {
        const row = hbox(12, {y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 12px; margin-top: 4px;'});
        const ringArea = this.canvas(56, (cr, w, h) => {
            const u = (this._data['usage'] as number | undefined) ?? 0;
            const l = level(u, this.limits.usage.warn, this.limits.usage.crit);
            const r = Math.min(w, h) / 2 - 5;
            ring(cr, w / 2, h / 2, r, 6, u / 100, this.color(l), this.palette.track);
        }, false);
        ringArea.set_size(56, 56);
        row.add_child(ringArea);
        const col = vbox(0, {y_align: Clutter.ActorAlign.CENTER});
        this._usageLabel = lbl('–', 'dp-big-s');
        this._infoLabel = lbl('', 'dp-small dp-dim');
        col.add_child(this._usageLabel);
        col.add_child(this._infoLabel);
        row.add_child(col);
        box.add_child(row);
        if (this.record.h >= 150 && this.show('graph')) {
            const g = this.canvas(40, (cr, w, h) => {
                const now = Date.now();
                const n = Math.max(20, Math.floor(w / 3));
                const u = this._usage.resample(this.graphWindow, n, now);
                lineGraph(cr, u, 0, 0, w, h, {min: 0, max: 100, color: this.palette.accentVivid});
                if (this.show('temp')) {
                    const t = this._temp.resample(this.graphWindow, n, now);
                    setColor(cr, this.palette.warn, 0);
                    lineGraph(cr, t, 0, 0, w, h, {min: 30, max: 110, color: {...this.palette.warn, a: 0.8}, fill: false, lineWidth: 1.2});
                }
            });
            g.style = 'margin-top: 6px;';
            box.add_child(g);
        }
    }

    protected buildDetail(box: St.BoxLayout): void {
        // user / system / iowait split
        box.add_child(heading(this.ctx._('Load')));
        this._split = this.canvas(8, (cr, w, h) => {
            const d = this._data;
            const parts = [
                {frac: ((d['user'] as number) ?? 0) / 100, color: this.palette.accentVivid},
                {frac: ((d['system'] as number) ?? 0) / 100, color: this.palette.warn},
                {frac: ((d['iowait'] as number) ?? 0) / 100, color: this.palette.crit},
            ];
            stackedBar(cr, 0, 0, w, h, parts, this.palette.track);
        });
        box.add_child(this._split);
        this._splitLegend = lbl('', 'dp-tiny dp-dim', {style: 'margin-top: 3px;'});
        box.add_child(this._splitLegend);

        box.add_child(heading(this.ctx._('Threads')));
        this._threadBox = vbox(3);
        box.add_child(this._threadBox);

        box.add_child(heading(this.ctx._('Status')));
        const stat = (key: string, label: string) => {
            const r = statRow(label);
            this._stats[key] = r.value;
            box.add_child(r.row);
        };
        stat('load', this.ctx._('Load average'));
        stat('uptime', this.ctx._('Uptime'));
        stat('procs', this.ctx._('Processes / threads'));
        stat('governor', this.ctx._('Governor'));
        stat('epp', this.ctx._('Energy preference'));
        stat('turbo', this.ctx._('Turbo'));
        stat('profile', this.ctx._('Power profile'));
        stat('power', this.ctx._('Package power'));

        box.add_child(heading(this.ctx._('Top processes')));
        box.add_child(this._procList.box);

        box.add_child(heading(this.ctx._('About this CPU')));
        this._staticBox = vbox(3);
        box.add_child(this._staticBox);
        this.onStaticInfo();
    }

    override onStaticInfo(): void {
        const s = this.ctx.statics()['cpu'] as Json | undefined;
        if (!s || !this._staticBox) return;
        this._staticBox.destroy_all_children();
        const add = (k: string, v: string) => {
            const r = statRow(k, v);
            r.value.clutter_text.line_wrap = true;
            this._staticBox.add_child(r.row);
        };
        add(this.ctx._('Model'), String(s['model'] ?? '–'));
        if (s['codename']) add(this.ctx._('Code name'), String(s['codename']));
        add(this.ctx._('Cores / threads'), `${s['cores']} / ${s['threads']}`);
        add(this.ctx._('Base / max clock'), `${F.mhz(s['base_mhz'] as number | null)} / ${F.mhz(s['max_mhz'] as number | null)}`);
        const c = (s['cache_bytes'] ?? {}) as Record<string, number>;
        const kib = (v: number | undefined) => (v === undefined ? '–' : v >= 1048576 ? `${F.num(v / 1048576, v % 1048576 ? 1 : 0)} MiB` : `${F.num(v / 1024)} KiB`);
        add(this.ctx._('Cache L1d / L1i'), `${kib(c['l1d'])} / ${kib(c['l1i'])}`);
        add(this.ctx._('Cache L2 / L3'), `${kib(c['l2'])} / ${kib(c['l3'])}`);
        const isa = (s['instruction_sets'] as string[] | undefined) ?? [];
        if (isa.length) add(this.ctx._('Instruction sets'), isa.join(', '));
        if (s['microcode']) add(this.ctx._('Microcode'), String(s['microcode']));
        const pl = (s['power_limits'] as Array<{name: string; watts: number}> | undefined) ?? [];
        if (pl.length) add(this.ctx._('Power limits'), pl.map(p => `${p.name === 'long_term' ? 'PL1' : 'PL2'} ${F.num(p.watts, 0)} W`).join(' · '));
        const m = s['mitigations'] as Json | undefined;
        if (m) {
            add(this.ctx._('Mitigations'), `${m['mitigated']} ${this.ctx._('active')}, ${m['not_affected']} ${this.ctx._('not affected')}, ${m['vulnerable']} ${this.ctx._('open')}`);
        }
        this._staticBuilt = true;
    }

    private ensureThreadRows(n: number): void {
        if (this._threadRows.length === n) return;
        this._threadBox.destroy_all_children();
        this._threadRows = [];
        for (let i = 0; i < n; i++) {
            const row = hbox(6);
            row.add_child(lbl(`${i}`, 'dp-tiny dp-dim', {style: 'min-width: 14px;'}));
            const entry = {frac: 0, bar: null as unknown as St.DrawingArea, pct: lbl('–', 'dp-tiny dp-num', {style: 'min-width: 34px;'}), mhz: lbl('–', 'dp-tiny dp-dim dp-num', {style: 'min-width: 58px;'}), temp: lbl('', 'dp-tiny dp-dim dp-num', {style: 'min-width: 38px;'})};
            entry.bar = this.canvas(6, (cr, w, h) => {
                bar(cr, 0, 0, w, h, entry.frac, this.palette.accentVivid, this.palette.track);
            });
            entry.bar.y_align = Clutter.ActorAlign.CENTER;
            row.add_child(entry.bar);
            row.add_child(entry.pct);
            row.add_child(entry.mhz);
            row.add_child(entry.temp);
            this._threadBox.add_child(row);
            this._threadRows.push(entry);
        }
    }

    onSnapshot(d: Json): void {
        const cpu = d['cpu'] as Json | undefined;
        if (cpu) {
            this._data = cpu;
            const ts = (d['ts'] as number | undefined) ?? Date.now();
            this._usage.push(ts, cpu['usage'] as number);
            if (cpu['temp_package'] !== null && cpu['temp_package'] !== undefined) this._temp.push(ts, cpu['temp_package'] as number);
            this.updateCompact(cpu);
            if (this.expanded) this.updateDetail(cpu);
            this.repaintAll();
        }
        const p = d['procs'] as Json | undefined;
        if (p && this.expanded) {
            this._procs = p;
            this.updateProcs();
        }
    }

    private updateCompact(c: Json): void {
        const u = c['usage'] as number;
        const l = level(u, this.limits.usage.warn, this.limits.usage.crit);
        this._usageLabel.text = F.pct(u, 0);
        this.setLevelClass(this._usageLabel, l);
        const parts: string[] = [];
        const t = c['temp_package'] as number | null;
        if (this.show('temp')) parts.push(F.temp(t, this.ctx.prefs.tempUnit));
        if (this.show('clock')) parts.push(F.mhz(c['avg_mhz'] as number | null));
        this._infoLabel.text = parts.join(' · ');
        const tl = level(t, this.limits.temp.warn, this.limits.temp.crit);
        if (tl !== 'normal') this._infoLabel.add_style_class_name(this.styleClassFor(tl));
        else {
            this._infoLabel.remove_style_class_name('dp-warn');
            this._infoLabel.remove_style_class_name('dp-crit');
        }
        const thr = c['throttle'] as Json | undefined;
        const active = !!thr?.['active'];
        if (active && !this._throttle) {
            this._throttle = chip(this.ctx._('Throttling'), 'crit');
            this.badgeBox.add_child(this._throttle);
        } else if (!active && this._throttle) {
            this._throttle.destroy();
            this._throttle = null;
        }
        void this._tempChip;
    }

    private updateDetail(c: Json): void {
        const threads = (c['threads'] as number[]) ?? [];
        const freq = (c['freq_mhz'] as number[]) ?? [];
        const temps = (c['temp_threads'] as Array<number | null>) ?? [];
        this.ensureThreadRows(threads.length);
        threads.forEach((u, i) => {
            const r = this._threadRows[i];
            if (!r) return;
            r.frac = u / 100;
            r.pct.text = F.pct(u, 0);
            r.mhz.text = F.mhz(freq[i] ?? null);
            r.temp.text = F.temp(temps[i] ?? null, this.ctx.prefs.tempUnit);
            r.bar.queue_repaint();
        });
        this._splitLegend.text = `${this.ctx._('User')} ${F.pct(c['user'] as number, 1)} · ${this.ctx._('System')} ${F.pct(c['system'] as number, 1)} · ${this.ctx._('I/O wait')} ${F.pct(c['iowait'] as number, 1)}`;
        const load = (c['load'] as number[]) ?? [];
        const s = this._stats;
        const set = (k: string, v: string) => {
            const l = s[k];
            if (l) l.text = v;
        };
        set('load', load.map(x => F.num(x, 2)).join(' · ') || '–');
        set('uptime', F.duration(c['uptime_s'] as number | null));
        set('procs', `${c['process_count'] ?? '–'} / ${c['thread_count'] ?? '–'}`);
        set('governor', String(c['governor'] ?? this.ctx._('Not available')));
        set('epp', String(c['epp'] ?? this.ctx._('Not available')));
        set('turbo', c['turbo'] === null || c['turbo'] === undefined ? this.ctx._('Not available') : c['turbo'] ? this.ctx._('On') : this.ctx._('Off'));
        set('profile', String(c['profile'] ?? this.ctx._('Not available')));
        const p = c['power_w'] as number | null;
        set('power', p === null || p === undefined ? this.ctx._('Not available, see Settings → Diagnostics') : F.watts(p));
    }

    private updateProcs(): void {
        const list = ((this._procs['cpu'] as ProcItem[]) ?? []);
        this._procList.update(list, p => F.pct(p.cpu_pct, 1), p => (p.count > 1 ? `${p.count} ${this.ctx._('processes')}` : this.ctx._('1 process')));
    }

    protected override onExpandedChanged(): void {
        if (this.expanded) {
            this.updateDetail(this._data);
            this.updateProcs();
            if (!this._staticBuilt) this.onStaticInfo();
        }
    }

    protected override refreshAll(): void {
        this.repaintAll();
        void sep;
    }
}
