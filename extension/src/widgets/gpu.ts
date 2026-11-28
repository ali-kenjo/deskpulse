/** GPU widget: every GPU of a (hybrid) laptop, with the dGPU power state as a first-class feature. */
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import type {Json} from '../daemonClient.js';
import {bar, lineGraph} from '../draw.js';
import * as F from '../format.js';
import {Series} from '../series.js';
import type {WidgetRecord} from '../settings.js';
import {WidgetBase, level} from './base.js';
import type {WidgetContext} from './context.js';
import {chip, hbox, heading, lbl, sep, statRow, tabStrip, vbox} from './kit.js';
import {limitsFor} from './thresholds.js';

interface GpuSeries {
    util: Series;
    temp: Series;
    vram: Series;
}

export class GpuWidget extends WidgetBase {
    private _gpus: Json[] = [];
    private _series = new Map<string, GpuSeries>();
    private _tab = 0;
    private _tabBox!: St.BoxLayout;
    private _view!: St.BoxLayout;
    private _detailView!: St.BoxLayout;
    private _prime = '';
    private _lastKey = '';
    private _tabKey = '';

    constructor(ctx: WidgetContext, rec: WidgetRecord) {
        super(ctx, rec);
    }

    get title(): string {
        return this.ctx._('GPU');
    }

    topics(): string[] {
        return ['gpu'];
    }

    protected override expandedTopics(): string[] {
        return ['gpu'];
    }

    private seriesFor(id: string): GpuSeries {
        let s = this._series.get(id);
        if (!s) {
            s = {util: new Series(), temp: new Series(), vram: new Series()};
            this._series.set(id, s);
            void this.seedGpu(id, s);
        }
        return s;
    }

    private async seedGpu(id: string, s: GpuSeries): Promise<void> {
        if (!this.ctx.client.available) return;
        try {
            s.util.setHistory(await this.ctx.client.getHistory(`gpu.${id}.util`, 3600));
            s.temp.setHistory(await this.ctx.client.getHistory(`gpu.${id}.temp`, 3600));
            s.vram.setHistory(await this.ctx.client.getHistory(`gpu.${id}.vram`, 3600));
            this.repaintAll();
        } catch {
            // live data will fill the graph
        }
    }

    protected override onDaemonAvailable(): void {
        for (const [id, s] of this._series) void this.seedGpu(id, s);
    }

    /** GPUs this widget shows (option "gpu-ids": comma-separated; empty = all). */
    private visible(): Json[] {
        const ids = this.optStr('gpu-ids', '').split(',').map(x => x.trim()).filter(Boolean);
        return ids.length ? this._gpus.filter(g => ids.includes(String(g['id']))) : this._gpus;
    }

    protected buildCompact(box: St.BoxLayout): void {
        this._tabBox = hbox(4, {x_expand: false, x_align: Clutter.ActorAlign.START, style: 'margin-top: 2px;'});
        box.add_child(this._tabBox);
        this._view = vbox(2, {y_expand: true});
        box.add_child(this._view);
        this.renderCompact();
    }

    protected buildDetail(box: St.BoxLayout): void {
        this._detailView = vbox(3);
        box.add_child(this._detailView);
    }

    private shortName(g: Json): string {
        const n = String(g['name'] ?? this.ctx._('GPU'));
        return n.replace(/^NVIDIA /, '').replace(/^GeForce /, '').replace(/ with Max-Q Design/, ' Max-Q').replace(/^Intel /, '').replace(/ Graphics$/, '');
    }

    private renderCompact(): void {
        const list = this.visible();
        this._view.destroy_all_children();
        if (list.length === 0) {
            this._tabBox.destroy_all_children();
            this._tabKey = '';
            this._view.add_child(lbl(this.ctx.client.available ? this.ctx._('No graphics device found') : this.ctx._('Waiting for the Deskpulse daemon…'), 'dp-small dp-dim', {style: 'margin-top: 12px;'}));
            return;
        }
        this._tab = Math.min(this._tab, list.length - 1);
        const tabKey = `${list.map(g => this.shortName(g)).join('|')}#${this._tab}`;
        if (tabKey !== this._tabKey) {
            // Rebuild the tab strip only when it changes, so clicks never race a refresh.
            this._tabKey = tabKey;
            this._tabBox.destroy_all_children();
            if (list.length > 1) {
                const t = tabStrip(list.map(g => this.shortName(g)), i => {
                    this._tab = i;
                    this.renderCompact();
                }, this._tab);
                this._tabBox.add_child(t.box);
            }
        }
        const g = list[this._tab] as Json;
        this.renderGpuRow(this._view, g);
        this._lastKey = this.keyOf(list);
    }

    private keyOf(list: Json[]): string {
        return list.map(g => `${g['id']}:${g['state']}`).join('|');
    }

    private renderGpuRow(box: St.BoxLayout, g: Json): void {
        const id = String(g['id']);
        const s = this.seriesFor(id);
        if (this.visible().length < 2) box.add_child(lbl(this.shortName(g), 'dp-small dp-dim', {style: 'margin-top: 2px;'}));
        if (g['state'] !== 'active') {
            const sleeping = g['state'] === 'sleeping';
            const row = hbox(8, {style: 'margin-top: 6px;'});
            row.add_child(chip(sleeping ? this.ctx._('Sleeping, power saving') : this.ctx._('Not available'), sleeping ? 'good' : 'warn'));
            box.add_child(row);
            if (!sleeping) {
                box.add_child(lbl(String(g['reason'] ?? ''), 'dp-tiny dp-dim', {style: 'margin-top: 4px;'}));
                box.add_child(lbl(String(g['hint'] ?? ''), 'dp-tiny dp-faint'));
            } else {
                box.add_child(lbl(this.ctx._('Powered down, not queried. It wakes when an app needs it.'), 'dp-tiny dp-faint', {style: 'margin-top: 4px;'}));
            }
            return;
        }
        const util = g['util'] as number | null;
        const lim = limitsFor(this.ctx.prefs, 'gpu_temp', g['temp_slowdown'] as number | null, this.record.opts);
        const row = hbox(10, {y_align: Clutter.ActorAlign.END, style: 'margin-top: 2px;'});
        const big = lbl(util === null || util === undefined ? '–' : F.pct(util, 0), 'dp-big-s');
        row.add_child(big);
        const temp = g['temp'] as number | null | undefined;
        const info = lbl(
            [this.show('temp') && temp !== null && temp !== undefined ? F.temp(temp, this.ctx.prefs.tempUnit) : '', this.show('clock') && g['clock_mhz'] ? F.mhz(g['clock_mhz'] as number) : ''].filter(Boolean).join(' · '),
            'dp-small dp-dim', {y_align: Clutter.ActorAlign.END, style: 'padding-bottom: 3px;'},
        );
        this.setLevelClass(info, level(temp, lim.warn, lim.crit));
        row.add_child(info);
        if (g['pstate']) {
            const badge = lbl(String(g['pstate']), 'dp-chip', {x_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END});
            row.add_child(badge);
        }
        box.add_child(row);
        const vt = g['vram_total'] as number | null | undefined;
        if (vt) {
            const frac = ((g['vram_used'] as number) ?? 0) / vt;
            const b = this.canvas(6, (cr, w, h) => bar(cr, 0, 0, w, h, frac, this.color(level(frac * 100, 80, 95)), this.palette.track));
            b.style = 'margin-top: 6px;';
            box.add_child(b);
            box.add_child(lbl(`${this.ctx._('VRAM')} ${F.gib(g['vram_used'] as number, 1)} / ${F.gib(vt, 1)}`, 'dp-tiny dp-dim', {style: 'margin-top: 2px;'}));
        }
        if (this.record.h >= 170 && this.show('graph')) {
            const gr = this.canvas(34, (cr, w, h) => {
                const now = Date.now();
                const n = Math.max(20, Math.floor(w / 3));
                lineGraph(cr, s.util.resample(this.graphWindow, n, now), 0, 0, w, h, {min: 0, max: 100, color: this.palette.accentVivid});
            });
            gr.style = 'margin-top: 6px;';
            box.add_child(gr);
        }
    }

    private renderDetail(): void {
        const box = this._detailView;
        box.destroy_all_children();
        if (this._prime) box.add_child(statRow(this.ctx._('Graphics mode (PRIME)'), this._prime).row);
        for (const g of this.visible()) {
            box.add_child(heading(String(g['name'] ?? 'GPU')));
            const add = (k: string, v: string) => box.add_child(statRow(k, v).row);
            add(this.ctx._('Driver'), String(g['driver'] || this.ctx._('none')));
            add(this.ctx._('Power state'), String(g['runtime_status'] ?? '–'));
            if (g['state'] !== 'active') {
                const msg = g['state'] === 'sleeping'
                    ? this.ctx._('The GPU is powered down to save battery. Deskpulse does not wake it; readings appear when an app uses it.')
                    : String(g['reason'] ?? '');
                box.add_child(lbl(msg, 'dp-small dp-dim', {style: 'margin: 4px 0;'}));
                if (g['hint']) box.add_child(lbl(String(g['hint']), 'dp-tiny dp-faint'));
                const st = g['static'] as Json | undefined;
                if (st) this.addStatic(box, st);
                continue;
            }
            const lim = limitsFor(this.ctx.prefs, 'gpu_temp', g['temp_slowdown'] as number | null, this.record.opts);
            const u = (k: string) => (g[k] === null || g[k] === undefined ? '–' : F.pct(g[k] as number, 0));
            add(this.ctx._('Utilisation'), u('util'));
            if (g['mem_util'] !== undefined) add(this.ctx._('Memory controller'), u('mem_util'));
            if (g['enc_util'] !== undefined) add(this.ctx._('Encoder / decoder'), `${u('enc_util')} / ${u('dec_util')}`);
            if (g['temp'] !== undefined && g['temp'] !== null) {
                const t = statRow(this.ctx._('Temperature'), F.temp(g['temp'] as number | null, this.ctx.prefs.tempUnit));
                this.setLevelClass(t.value, level(g['temp'] as number | null, lim.warn, lim.crit));
                box.add_child(t.row);
            }
            if (g['temp_slowdown']) add(this.ctx._('Slowdown / shutdown'), `${F.temp(g['temp_slowdown'] as number, this.ctx.prefs.tempUnit)} / ${F.temp(g['temp_shutdown'] as number | null, this.ctx.prefs.tempUnit)}`);
            if (g['temp_junction'] !== undefined) add(this.ctx._('Junction / memory'), `${F.temp(g['temp_junction'] as number | null, this.ctx.prefs.tempUnit)} / ${F.temp(g['temp_memory'] as number | null, this.ctx.prefs.tempUnit)}`);
            if (g['vram_total']) add(this.ctx._('VRAM'), `${F.gib(g['vram_used'] as number)} / ${F.gib(g['vram_total'] as number)}`);
            add(this.ctx._('Core clock'), `${F.mhz(g['clock_mhz'] as number | null)}${g['clock_max_mhz'] ? ` / ${F.mhz(g['clock_max_mhz'] as number)}` : ''}`);
            if (g['mem_clock_mhz'] !== undefined && g['mem_clock_mhz'] !== null) add(this.ctx._('Memory clock'), `${F.mhz(g['mem_clock_mhz'] as number)}${g['mem_clock_max_mhz'] ? ` / ${F.mhz(g['mem_clock_max_mhz'] as number)}` : ''}`);
            if (g['pstate']) add(this.ctx._('Performance state'), String(g['pstate']));
            const thr = (g['throttle'] as string[] | undefined) ?? [];
            if (g['throttle'] !== undefined) add(this.ctx._('Clock limits'), thr.length ? thr.join(', ') : this.ctx._('None'));
            const pw = g['power_w'] as number | null | undefined;
            if ('power_w' in g) add(this.ctx._('Power draw / limit'), pw === null || pw === undefined ? this.ctx._('Not available') : `${F.watts(pw)}${g['power_limit_w'] ? ` / ${F.watts(g['power_limit_w'] as number)}` : ''}`);
            if (g['fan_pct'] !== undefined) add(this.ctx._('Fan'), g['fan_pct'] === null ? this.ctx._('Not available (laptop)') : F.pct(g['fan_pct'] as number, 0));
            const pc = g['pcie'] as Json | undefined;
            const st = g['static'] as Json | undefined;
            if (pc?.['gen']) add(this.ctx._('PCIe link'), `Gen ${pc['gen']} ×${pc['width']}${st?.['pcie_max_gen'] ? ` (max Gen ${st['pcie_max_gen']} ×${st['pcie_max_width']})` : ''}`);
            if (st) this.addStatic(box, st);
            const procs = (g['processes'] as Json[] | undefined) ?? [];
            if (procs.length) {
                box.add_child(heading(this.ctx._('Processes')));
                for (const p of procs.slice(0, 6)) {
                    const mem = p['vram'] ?? p['mem'];
                    const right = p['engine_pct'] !== undefined && p['engine_pct'] !== null ? `${F.pct(p['engine_pct'] as number, 0)} · ${F.bytes(mem as number | null, 0)}` : F.bytes(mem as number | null, 0);
                    box.add_child(statRow(String(p['name'] ?? p['pid']), right).row);
                }
            }
            box.add_child(sep());
        }
    }

    private addStatic(box: St.BoxLayout, st: Json): void {
        const add = (k: string, v: string) => box.add_child(statRow(k, v).row);
        if (st['driver_version']) add(this.ctx._('Driver version'), String(st['driver_version']));
        if (st['cuda_version']) add(this.ctx._('CUDA version'), String(st['cuda_version']));
        if (st['vbios']) add(this.ctx._('VBIOS'), this.privacy(String(st['vbios'])));
    }

    onSnapshot(d: Json): void {
        const g = d['gpu'] as Json | undefined;
        if (!g) return;
        this._gpus = (g['gpus'] as Json[]) ?? [];
        this._prime = String(g['prime_mode'] ?? '');
        const ts = (d['ts'] as number | undefined) ?? Date.now();
        for (const gpu of this._gpus) {
            if (gpu['state'] !== 'active') continue;
            const s = this.seriesFor(String(gpu['id']));
            if (typeof gpu['util'] === 'number') s.util.push(ts, gpu['util']);
            if (typeof gpu['temp'] === 'number') s.temp.push(ts, gpu['temp']);
        }
        this.renderCompact();
        if (this.expanded) this.renderDetail();
        this.repaintAll();
    }

    protected override onExpandedChanged(): void {
        if (this.expanded) this.renderDetail();
    }

    protected override refreshAll(): void {
        if (this._view) this.renderCompact();
        this.repaintAll();
        void this._lastKey;
    }
}
