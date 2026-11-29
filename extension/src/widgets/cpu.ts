/** CPU widget: usage ring, load split, per-thread strip, system stats, optional top processes and history graph. */
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import type {Json} from '../daemonClient.js';
import {bar, lineGraph, ring, roundRect, setColor, stackedBar} from '../draw.js';
import * as F from '../format.js';
import {Series} from '../series.js';
import type {WidgetRecord} from '../settings.js';
import {WidgetBase, level} from './base.js';
import type {WidgetContext} from './context.js';
import {chip, heading, hbox, lbl, ProcList, statGrid, statRow, vbox, type ProcItem} from './kit.js';
import {shortCpuModel} from './cpuModel.js';
import {limitsFor} from './thresholds.js';

export class CpuWidget extends WidgetBase {
    private _usage = new Series();
    private _temp = new Series();
    private _data: Json = {};
    private _procs: Json = {};
    private _usageLabel!: St.Label;
    private _infoLabel!: St.Label;
    private _modelLabel: St.Label | null = null;
    private _profileChip: St.Label | null = null;
    private _throttle: St.Label | null = null;
    private _compactSplitLegend: St.Label | null = null;
    private _compactMeta: Record<string, St.Label> = {};
    private _compactProcs: ProcList | null = null;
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

    private showCompactProcs(): boolean {
        return this.record.h >= 270 && this.optBool('show-procs', true);
    }

    protected override wantProcs(): boolean {
        return this.showCompactProcs();
    }

    protected override historySeries(): Array<[string, Series]> {
        return [['cpu.usage', this._usage], ['cpu.temp', this._temp]];
    }

    private get limits() {
        return {
            temp: limitsFor(this.ctx.prefs, 'cpu_temp', this._data['temp_crit'] as number | null | undefined, this.record.opts),
            usage: limitsFor(this.ctx.prefs, 'cpu_high', null, this.record.opts),
        };
    }

    protected buildCompact(box: St.BoxLayout): void {
        const row = hbox(10, {y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 10px; margin-top: 2px;'});
        const ringSize = this.record.h >= 190 ? 50 : 54;
        const ringArea = this.canvas(ringSize, (cr, w, h) => {
            const u = (this._data['usage'] as number | undefined) ?? 0;
            const l = level(u, this.limits.usage.warn, this.limits.usage.crit);
            const r = Math.min(w, h) / 2 - 4;
            ring(cr, w / 2, h / 2, r, 5.5, u / 100, this.color(l), this.palette.track);
        }, false);
        ringArea.set_size(ringSize, ringSize);
        row.add_child(ringArea);
        const col = vbox(0, {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._usageLabel = lbl('–', 'dp-big-s');
        this._infoLabel = lbl('', 'dp-tiny dp-dim', {}, true);
        col.add_child(this._usageLabel);
        col.add_child(this._infoLabel);
        if (this.show('model')) {
            this._modelLabel = lbl('', 'dp-micro dp-faint', {visible: false}, true);
            col.add_child(this._modelLabel);
            this.updateModelLabel();
        }
        row.add_child(col);
        box.add_child(row);

        // Always-visible Section 1: User / System / IO split bar
        if (this.record.h >= 160 && this.show('split')) {
            const splitWrap = vbox(2, {style: 'margin-top: 4px;'});
            const sb = this.canvas(5, (cr, w, h) => {
                const d = this._data;
                stackedBar(cr, 0, 0, w, h, [
                    {frac: ((d['user'] as number) ?? 0) / 100, color: this.palette.accentVivid},
                    {frac: ((d['system'] as number) ?? 0) / 100, color: this.palette.warn},
                    {frac: ((d['iowait'] as number) ?? 0) / 100, color: this.palette.crit},
                ], this.palette.track);
            });
            this._compactSplitLegend = lbl('', 'dp-micro dp-dim', {}, true);
            splitWrap.add_child(sb);
            splitWrap.add_child(this._compactSplitLegend);
            box.add_child(splitWrap);
        }

        // Always-visible Section 2: Per-thread equalizer strip
        if (this.record.h >= 184 && this.show('cores')) {
            const coreCanvas = this.canvas(18, (cr, w, h) => {
                const threads = (this._data['threads'] as number[] | undefined) ?? [];
                const n = threads.length;
                if (n === 0) return;
                const gap = n > 16 ? 2 : 4;
                const bw = Math.max(2, (w - gap * (n - 1)) / n);
                const r = Math.min(3, bw / 2, h / 2);
                for (let i = 0; i < n; i++) {
                    const u = Math.min(100, Math.max(0, threads[i] ?? 0));
                    const x = i * (bw + gap);
                    roundRect(cr, x, 0, bw, h, r);
                    setColor(cr, this.palette.track);
                    cr.fill();
                    const fh = Math.max(2.5, (u / 100) * h);
                    roundRect(cr, x, h - fh, bw, fh, Math.min(r, fh / 2));
                    setColor(cr, this.color(level(u, this.limits.usage.warn, this.limits.usage.crit)));
                    cr.fill();
                }
            });
            coreCanvas.style = 'margin-top: 5px;';
            box.add_child(coreCanvas);
        }

        // Always-visible Section 3: Load / Uptime / Governor / Procs grid
        if (this.record.h >= 210 && this.show('meta')) {
            const grid = statGrid([
                ['load', this.ctx._('Load (1/5/15)')],
                ['uptime', this.ctx._('Uptime')],
                ['gov', this.ctx._('Governor')],
                ['procs', this.ctx._('Procs / Threads')],
            ]);
            this._compactMeta = grid.values;
            box.add_child(grid.box);
        }

        // Always-visible Section 4: Top 3 CPU apps (L size / opt-in)
        if (this.showCompactProcs()) {
            const wrap = vbox(3, {style_class: 'dp-section'});
            wrap.add_child(lbl(this.ctx._('TOP APPS'), 'dp-stat-key'));
            this._compactProcs = new ProcList(3, true);
            wrap.add_child(this._compactProcs.box);
            box.add_child(wrap);
        }

        // Section 5: History graph
        if (this.record.h >= 145 && this.show('graph')) {
            const g = this.canvas(this.record.h >= 210 ? 28 : 36, (cr, w, h) => {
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
            g.style = 'margin-top: 5px;';
            box.add_child(g);
        }
    }

    protected buildDetail(box: St.BoxLayout): void {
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

    private updateModelLabel(): void {
        if (!this._modelLabel) return;
        const s = this.ctx.statics()['cpu'] as Json | undefined;
        const model = shortCpuModel(s?.['model'] as string | undefined);
        this._modelLabel.text = model;
        this._modelLabel.visible = model.length > 0;
    }

    override onStaticInfo(): void {
        this.updateModelLabel();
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
        if (p && (this.expanded || this._compactProcs)) {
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
        const pw = c['power_w'] as number | null | undefined;
        if (pw !== null && pw !== undefined) parts.push(F.watts(pw));
        this._infoLabel.text = parts.join(' · ');
        this.setLevelClass(this._infoLabel, level(this.show('temp') ? t : null, this.limits.temp.warn, this.limits.temp.crit));

        const prof = c['profile'] as string | null | undefined;
        if (prof) {
            if (!this._profileChip) {
                this._profileChip = chip(prof);
                this.badgeBox.add_child(this._profileChip);
            } else {
                this._profileChip.text = prof;
            }
        } else if (this._profileChip) {
            this._profileChip.destroy();
            this._profileChip = null;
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

        if (this._compactSplitLegend) {
            this._compactSplitLegend.text = `${this.ctx._('Usr')} ${F.pct(c['user'] as number, 0)} · ${this.ctx._('Sys')} ${F.pct(c['system'] as number, 0)} · ${this.ctx._('IO')} ${F.pct(c['iowait'] as number, 0)}`;
        }
        const m = this._compactMeta;
        if (m['load']) {
            const load = (c['load'] as number[]) ?? [];
            m['load'].text = load.map(x => F.num(x, 2)).join(' · ') || '–';
        }
        if (m['uptime']) m['uptime'].text = F.duration(c['uptime_s'] as number | null);
        if (m['gov']) {
            const gov = String(c['governor'] ?? '–');
            const turbo = c['turbo'] === true ? ' · Turbo' : '';
            m['gov'].text = `${gov}${turbo}`;
        }
        if (m['procs']) m['procs'].text = `${c['process_count'] ?? '–'} / ${c['thread_count'] ?? '–'}`;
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
        const list = (this._procs['cpu'] as ProcItem[]) ?? [];
        const fmtVal = (p: ProcItem) => F.pct(p.cpu_pct, 1);
        const fmtSub = (p: ProcItem) => (p.count > 1 ? `${p.count} ${this.ctx._('processes')}` : this.ctx._('1 process'));
        if (this.expanded) this._procList.update(list, fmtVal, fmtSub);
        this._compactProcs?.update(list, fmtVal, fmtSub);
    }

    protected override onExpandedChanged(): void {
        if (this.expanded) {
            this.updateDetail(this._data);
            this.updateProcs();
            if (!this._staticBuilt) this.onStaticInfo();
        }
    }

    protected override refreshAll(): void {
        this.updateModelLabel();
        if (Object.keys(this._data).length > 0 && this._usageLabel) {
            this.updateCompact(this._data);
            if (this.expanded) this.updateDetail(this._data);
        }
        this.repaintAll();
    }
}
