/** GPU widget: stacked multi-GPU view with in-place updates and first-class dGPU power state. */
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

interface GpuRowView {
    id: string;
    utilLabel?: St.Label;
    infoLabel?: St.Label;
    pstateChip?: St.Label;
    vramLabel?: St.Label;
    vramFrac: number;
    vramBar?: St.DrawingArea;
    metaLabel?: St.Label;
    graph?: St.DrawingArea;
}

export class GpuWidget extends WidgetBase {
    private _gpus: Json[] = [];
    private _series = new Map<string, GpuSeries>();
    private _tab = 0;
    private _tabBox!: St.BoxLayout;
    private _view!: St.BoxLayout;
    private _detailView!: St.BoxLayout;
    private _prime = '';
    private _primeChip: St.Label | null = null;
    private _structureKey = '';
    private _tabKey = '';
    private _rows = new Map<string, GpuRowView>();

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

    protected override wantGpuDetails(): boolean {
        return this.show('details');
    }

    private get tabbed(): boolean {
        return this.optStr('gpu-layout', 'stacked') === 'tabs';
    }

    protected override needsLockedPointer(): boolean {
        return this.tabbed && this.visible().length > 1;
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
            if (!this.isDestroyed) this.repaintAll();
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
        this._view = vbox(4, {y_expand: true});
        box.add_child(this._view);
        this.syncCompact();
    }

    protected buildDetail(box: St.BoxLayout): void {
        this._detailView = vbox(3);
        box.add_child(this._detailView);
    }

    private shortName(g: Json): string {
        const n = String(g['name'] ?? this.ctx._('GPU'));
        return n
            .replace(/^NVIDIA /, '')
            .replace(/^GeForce /, '')
            .replace(/ with Max-Q Design/, ' Max-Q')
            .replace(/^Intel /, '')
            .replace(/ Graphics$/, '');
    }

    private structureOf(list: Json[]): string {
        const shown = this.tabbed ? [list[this._tab]].filter((x): x is Json => !!x) : list;
        return `${this.tabbed ? 'T' : 'S'}|${this.record.h}|${shown.map(g => `${g['id']}:${g['state']}:${g['vram_total'] ? 1 : 0}`).join(',')}`;
    }

    /** Rebuild compact DOM only when the GPU list or active/sleeping states change; otherwise update in place. */
    private syncCompact(): void {
        const list = this.visible();
        this.updatePrimeBadge();

        if (list.length === 0) {
            const key = this.ctx.client.available ? 'empty-avail' : 'empty-wait';
            if (key !== this._structureKey) {
                this._structureKey = key;
                this._tabKey = '';
                this._rows.clear();
                this._tabBox.destroy_all_children();
                this._view.destroy_all_children();
                this._view.add_child(lbl(
                    this.ctx.client.available ? this.ctx._('No graphics device found') : this.ctx._('Waiting for the Deskpulse daemon…'),
                    'dp-small dp-dim',
                    {style: 'margin-top: 12px;'},
                ));
            }
            return;
        }

        this._tab = Math.min(this._tab, list.length - 1);
        const tabKey = this.tabbed && list.length > 1 ? `${list.map(g => this.shortName(g)).join('|')}#${this._tab}` : '';
        if (tabKey !== this._tabKey) {
            this._tabKey = tabKey;
            this._tabBox.destroy_all_children();
            this._tabBox.visible = tabKey !== '';
            if (tabKey) {
                const t = tabStrip(list.map(g => this.shortName(g)), i => {
                    this._tab = i;
                    this.syncCompact();
                }, this._tab);
                this._tabBox.add_child(t.box);
            }
            this.updateReactivity();
        }

        const shown = this.tabbed ? [list[this._tab] as Json] : list;
        const structKey = this.structureOf(list);
        if (structKey !== this._structureKey) {
            this._structureKey = structKey;
            this._rows.clear();
            this._view.destroy_all_children();
            const multi = shown.length > 1;
            // Show history graph on the first active GPU when height permits.
            const graphIdx = shown.findIndex(g => g['state'] === 'active');
            shown.forEach((g, idx) => {
                const section = vbox(2, idx > 0 ? {style_class: 'dp-section'} : {});
                const rv = this.buildGpuSection(section, g, multi, idx === graphIdx);
                this._rows.set(String(g['id']), rv);
                this._view.add_child(section);
            });
        }

        for (const g of shown) {
            const rv = this._rows.get(String(g['id']));
            if (rv) this.updateGpuSection(rv, g);
        }
    }

    private updatePrimeBadge(): void {
        if (this._prime) {
            if (!this._primeChip) {
                this._primeChip = chip(this._prime);
                this.badgeBox.add_child(this._primeChip);
            } else {
                this._primeChip.text = this._prime;
            }
        } else if (this._primeChip) {
            this._primeChip.destroy();
            this._primeChip = null;
        }
    }

    private buildGpuSection(box: St.BoxLayout, g: Json, multi: boolean, withGraph: boolean): GpuRowView {
        const id = String(g['id']);
        const rv: GpuRowView = {id, vramFrac: 0};
        const drv = String(g['driver'] ?? '');
        const head = hbox(6, {y_align: Clutter.ActorAlign.CENTER});
        if (!this.tabbed || this.visible().length < 2) {
            head.add_child(lbl(this.shortName(g), 'dp-tiny', {x_expand: true}, true));
        }

        if (g['state'] !== 'active') {
            const sleeping = g['state'] === 'sleeping';
            head.add_child(chip(sleeping ? this.ctx._('Sleeping') : this.ctx._('Unavailable'), sleeping ? 'good' : 'warn'));
            box.add_child(head);
            if (!multi) {
                const sub = sleeping
                    ? this.ctx._('Powered down, not queried. Wakes when needed.')
                    : String(g['reason'] ?? '');
                if (sub) box.add_child(lbl(sub, 'dp-micro dp-faint', {}, true));
            }
            return rv;
        }

        if (drv) head.add_child(lbl(drv, 'dp-micro dp-faint'));
        rv.pstateChip = chip('');
        rv.pstateChip.visible = false;
        head.add_child(rv.pstateChip);
        box.add_child(head);

        const row = hbox(8, {y_align: Clutter.ActorAlign.END});
        rv.utilLabel = lbl('–', multi ? 'dp-mid' : 'dp-big-s');
        rv.infoLabel = lbl('', 'dp-tiny dp-dim', {x_expand: true, y_align: Clutter.ActorAlign.END, style: 'padding-bottom: 2px;'}, true);
        row.add_child(rv.utilLabel);
        row.add_child(rv.infoLabel);
        box.add_child(row);

        if (g['vram_total']) {
            const b = this.canvas(5, (cr, w, h) => {
                bar(cr, 0, 0, w, h, rv.vramFrac, this.color(level(rv.vramFrac * 100, 80, 95)), this.palette.track);
            });
            b.style = 'margin-top: 3px;';
            rv.vramBar = b;
            rv.vramLabel = lbl('', 'dp-micro dp-dim', {}, true);
            box.add_child(b);
            box.add_child(rv.vramLabel);
        }

        if (this.record.h >= 180 && this.show('details')) {
            rv.metaLabel = lbl('', 'dp-micro dp-dim', {}, true);
            box.add_child(rv.metaLabel);
        }

        if (withGraph && this.record.h >= 165 && this.show('graph')) {
            const s = this.seriesFor(id);
            const gr = this.canvas(multi ? 26 : 34, (cr, w, h) => {
                const now = Date.now();
                const n = Math.max(20, Math.floor(w / 3));
                lineGraph(cr, s.util.resample(this.graphWindow, n, now), 0, 0, w, h, {min: 0, max: 100, color: this.palette.accentVivid});
            });
            gr.style = 'margin-top: 4px;';
            rv.graph = gr;
            box.add_child(gr);
        }
        return rv;
    }

    private updateGpuSection(rv: GpuRowView, g: Json): void {
        if (g['state'] !== 'active') return;
        const util = g['util'] as number | null | undefined;
        if (rv.utilLabel) rv.utilLabel.text = util === null || util === undefined ? '–' : F.pct(util, 0);

        const lim = limitsFor(this.ctx.prefs, 'gpu_temp', g['temp_slowdown'] as number | null, this.record.opts);
        const temp = g['temp'] as number | null | undefined;
        if (rv.infoLabel) {
            const parts: string[] = [];
            if (this.show('temp') && temp !== null && temp !== undefined) parts.push(F.temp(temp, this.ctx.prefs.tempUnit));
            if (this.show('clock') && g['clock_mhz']) parts.push(F.mhz(g['clock_mhz'] as number));
            if (typeof g['power_w'] === 'number') parts.push(F.watts(g['power_w']));
            rv.infoLabel.text = parts.join(' · ');
            this.setLevelClass(rv.infoLabel, level(temp, lim.warn, lim.crit));
        }

        if (rv.pstateChip) {
            if (g['pstate']) {
                rv.pstateChip.text = String(g['pstate']);
                rv.pstateChip.visible = true;
            } else {
                rv.pstateChip.visible = false;
            }
        }

        const vt = g['vram_total'] as number | null | undefined;
        if (vt && rv.vramLabel) {
            const vu = (g['vram_used'] as number) ?? 0;
            rv.vramFrac = vu / vt;
            rv.vramLabel.text = `${this.ctx._('VRAM')} ${F.gib(vu, 1)} / ${F.gib(vt, 1)} (${F.pct(rv.vramFrac * 100, 0)})`;
        }

        if (rv.metaLabel) {
            const meta: string[] = [];
            if (typeof g['mem_clock_mhz'] === 'number') meta.push(`${this.ctx._('Mem')} ${F.mhz(g['mem_clock_mhz'])}`);
            if (typeof g['enc_util'] === 'number' || typeof g['dec_util'] === 'number') {
                meta.push(`${this.ctx._('Enc/Dec')} ${F.pct(g['enc_util'] as number | null, 0)}/${F.pct(g['dec_util'] as number | null, 0)}`);
            }
            if (typeof g['fan_pct'] === 'number') meta.push(`${this.ctx._('Fan')} ${F.pct(g['fan_pct'], 0)}`);
            const pc = g['pcie'] as Json | undefined;
            if (pc?.['gen']) meta.push(`PCIe ${pc['gen']} ×${pc['width']}`);
            if (meta.length === 0 && typeof g['clock_min_mhz'] === 'number' && typeof g['clock_max_mhz'] === 'number') {
                meta.push(`${this.ctx._('Range')} ${F.mhz(g['clock_min_mhz'])}–${F.mhz(g['clock_max_mhz'])}`);
            }
            rv.metaLabel.text = meta.join(' · ');
            rv.metaLabel.visible = meta.length > 0;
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
        this.syncCompact();
        if (this.expanded) this.renderDetail();
        this.repaintAll();
    }

    protected override onExpandedChanged(): void {
        if (this.expanded) this.renderDetail();
    }

    protected override refreshAll(): void {
        if (this._view) this.syncCompact();
        if (this.expanded && this._detailView) this.renderDetail();
        this.repaintAll();
    }
}
