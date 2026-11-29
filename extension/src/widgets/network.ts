/** Network widget: live speeds, Wi-Fi/link specs, IP, live latency, daily/monthly usage and history. */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import type {Json} from '../daemonClient.js';
import {capsule, lineGraph, setColor} from '../draw.js';
import * as F from '../format.js';
import {Series} from '../series.js';
import type {WidgetRecord} from '../settings.js';
import {WidgetBase, level} from './base.js';
import type {WidgetContext} from './context.js';
import {chip, hbox, heading, lbl, sep, statGrid, statRow, tabStrip, textButton, vbox} from './kit.js';

export class NetworkWidget extends WidgetBase {
    private _rx = new Series();
    private _tx = new Series();
    private _data: Json = {};
    private _nameLabel!: St.Label;
    private _sigPctLabel!: St.Label;
    private _icon!: St.Icon;
    private _rxLabel!: St.Label;
    private _txLabel!: St.Label;
    private _signal!: St.DrawingArea;
    private _vpnChip: St.Label | null = null;
    private _meteredChip: St.Label | null = null;
    private _compactInfo: Record<string, St.Label> = {};
    private _detailBox!: St.BoxLayout;
    private _usageBox!: St.BoxLayout;
    private _detailSig = '';
    private _usageTab = 0;
    private _usage: Json | null = null;
    private _usageTimer = 0;
    private _confirmReset = false;
    private _showMac = false;

    constructor(ctx: WidgetContext, rec: WidgetRecord) {
        super(ctx, rec);
    }

    get title(): string {
        return this.ctx._('Network');
    }

    topics(): string[] {
        return ['net'];
    }

    protected override wantLatency(): boolean {
        return this.record.h >= 195 && this.show('latency');
    }

    protected override historySeries(): Array<[string, Series]> {
        return [['net.rx', this._rx], ['net.tx', this._tx]];
    }

    private wantsCompactUsage(): boolean {
        return this.record.h >= 195 && this.show('usage') && this.ctx.prefs.bool('usage-enabled');
    }

    override start(): void {
        super.start();
        this.syncUsageTimer();
    }

    override pause(): void {
        this.stopUsageTimer();
        super.pause();
    }

    override resume(): void {
        super.resume();
        this.syncUsageTimer();
    }

    override destroy(): void {
        this.stopUsageTimer();
        super.destroy();
    }

    private stopUsageTimer(): void {
        if (this._usageTimer) {
            GLib.source_remove(this._usageTimer);
            this._usageTimer = 0;
        }
    }

    private syncUsageTimer(): void {
        const want = this.expanded || this.wantsCompactUsage();
        if (want) {
            void this.loadUsage();
            if (!this._usageTimer) {
                this._usageTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
                    void this.loadUsage();
                    return GLib.SOURCE_CONTINUE;
                });
            }
        } else {
            this.stopUsageTimer();
        }
    }

    protected buildCompact(box: St.BoxLayout): void {
        const top = hbox(6, {y_align: Clutter.ActorAlign.CENTER, style: 'margin-top: 2px; spacing: 6px;'});
        this._icon = new St.Icon({icon_name: 'network-wireless-symbolic', icon_size: 17, y_align: Clutter.ActorAlign.CENTER});
        this._nameLabel = lbl('–', 'dp-small', {x_expand: true}, true);
        this._sigPctLabel = lbl('', 'dp-micro dp-dim dp-num');
        this._signal = this.canvas(15, (cr, _w, h) => {
            const wifi = (this._data['details'] as Json | undefined)?.['wifi'] as Json | undefined;
            if (!wifi) return;
            const sig = (wifi['signal'] as number) ?? 0;
            const bars = sig >= 75 ? 4 : sig >= 50 ? 3 : sig >= 25 ? 2 : sig > 0 ? 1 : 0;
            const bw = 3;
            for (let i = 0; i < 4; i++) {
                const bh = 4 + i * 3;
                capsule(cr, i * (bw + 2), h - bh, bw, bh);
                setColor(cr, i < bars ? this.palette.accentVivid : this.palette.track);
                cr.fill();
            }
        }, false);
        this._signal.set_size(20, 15);
        top.add_child(this._icon);
        top.add_child(this._nameLabel);
        top.add_child(this._sigPctLabel);
        top.add_child(this._signal);
        box.add_child(top);

        const speeds = hbox(12, {style: 'margin-top: 4px;'});
        const mk = (arrow: string): {col: St.BoxLayout; value: St.Label} => {
            const col = vbox(0, {x_expand: true});
            col.add_child(lbl(arrow, 'dp-micro dp-dim'));
            const v = lbl('–', this.record.w >= 250 ? 'dp-mid' : 'dp-small', {}, true);
            col.add_child(v);
            return {col, value: v};
        };
        const d = mk(`↓ ${this.ctx._('Download')}`);
        const u = mk(`↑ ${this.ctx._('Upload')}`);
        this._rxLabel = d.value;
        this._txLabel = u.value;
        speeds.add_child(d.col);
        speeds.add_child(u.col);
        box.add_child(speeds);

        // Always-visible info grid: Link / IP / Latency / Data usage
        const entries: Array<[string, string]> = [];
        if (this.record.h >= 170 && this.show('details')) {
            entries.push(['link', this.ctx._('Link')]);
            entries.push(['ip', this.ctx._('Address')]);
        }
        if (this.record.h >= 195 && this.show('latency')) {
            entries.push(['latency', this.ctx._('Ping (GW / Host)')]);
        }
        if (this.record.h >= 195 && this.show('usage')) {
            entries.push(['usage', this.ctx._('Usage (Today / Mo)')]);
        }
        if (entries.length > 0) {
            const grid = statGrid(entries);
            this._compactInfo = grid.values;
            box.add_child(grid.box);
        }

        if (this.record.h >= 145 && this.show('graph')) {
            const g = this.canvas(entries.length > 2 ? 26 : 34, (cr, w, h) => {
                const now = Date.now();
                const n = Math.max(20, Math.floor(w / 3));
                const rx = this._rx.resample(this.graphWindow, n, now);
                const tx = this._tx.resample(this.graphWindow, n, now);
                const max = Math.max(1024 * 64, this._rx.max(this.graphWindow, now), this._tx.max(this.graphWindow, now)) * 1.1;
                lineGraph(cr, rx, 0, 0, w, h, {min: 0, max, color: this.palette.accentVivid});
                lineGraph(cr, tx, 0, 0, w, h, {min: 0, max, color: {...this.palette.warn, a: 0.9}, fill: false, lineWidth: 1.2});
            });
            g.style = 'margin-top: 5px;';
            box.add_child(g);
        }
    }

    protected buildDetail(box: St.BoxLayout): void {
        this._detailBox = vbox(3, {style: 'margin-top: 4px;'});
        box.add_child(this._detailBox);
        box.add_child(heading(this.ctx._('Data usage')));
        this._usageBox = vbox(4);
        box.add_child(this._usageBox);
        this.renderUsage();
    }

    private renderDetailsIfChanged(): void {
        const n = this._data;
        const sig = JSON.stringify([n['primary'], n['kind'], n['details'], n['latency'], n['public_ip'], this.ctx.prefs.privacy, this._showMac]);
        if (sig !== this._detailSig) this.renderDetails();
    }

    private renderDetails(): void {
        const n = this._data;
        this._detailSig = JSON.stringify([n['primary'], n['kind'], n['details'], n['latency'], n['public_ip'], this.ctx.prefs.privacy, this._showMac]);
        const b = this._detailBox;
        b.destroy_all_children();
        const det = (this._data['details'] as Json | undefined) ?? {};
        const add = (k: string, v: string) => b.add_child(statRow(k, v).row);
        const kind = String(this._data['kind'] ?? '');
        add(this.ctx._('Interface'), `${this._data['primary'] ?? '–'} (${kind || '–'})`);
        if (det['available'] === false) {
            b.add_child(lbl(String(det['reason'] ?? ''), 'dp-small dp-dim', {style: 'margin: 4px 0;'}));
            b.add_child(lbl(String(det['hint'] ?? ''), 'dp-tiny dp-faint'));
        }
        const w = det['wifi'] as Json | undefined;
        if (w) {
            add(this.ctx._('Network name (SSID)'), this.ctx.prefs.privacy ? '••••••' : String(w['ssid']));
            add(this.ctx._('Band / channel'), `${w['band']} · ${this.ctx._('channel')} ${w['channel'] ?? '–'} (${w['frequency_mhz']} MHz)`);
            add(this.ctx._('Link rate'), w['link_mbps'] ? `${w['link_mbps']} Mbit/s` : '–');
            add(this.ctx._('Security'), String(w['security']));
            add(this.ctx._('Signal'), F.pct(w['signal'] as number, 0));
        }
        const v4 = (det['ipv4'] as string[] | undefined) ?? [];
        const v6 = (det['ipv6'] as string[] | undefined) ?? [];
        add(this.ctx._('IPv4'), v4.length ? this.privacy(v4.join(', ')) : '–');
        add(this.ctx._('IPv6'), v6.length ? this.privacy(v6[0] ?? '') + (v6.length > 1 ? ` +${v6.length - 1}` : '') : '–');
        add(this.ctx._('Gateway'), det['gateway'] ? this.privacy(String(det['gateway'])) : '–');
        const dns = (det['dns'] as string[] | undefined) ?? [];
        add(this.ctx._('DNS'), dns.length ? this.privacy(dns.join(', ')) : '–');
        const macRow = statRow(this.ctx._('MAC address'), this._showMac && !this.ctx.prefs.privacy ? String(det['mac'] ?? '–') : '••:••:••:••:••:••');
        macRow.row.reactive = true;
        macRow.row.connect('button-release-event', () => {
            this._showMac = !this._showMac;
            this.renderDetails();
            return Clutter.EVENT_STOP;
        });
        b.add_child(macRow.row);
        const vpn = det['vpn'] as Json | undefined;
        add(this.ctx._('VPN'), vpn?.['active'] ? `${this.ctx._('Connected')} (${vpn['name'] ?? ''})` : this.ctx._('Off'));
        add(this.ctx._('Metered connection'), det['metered'] ? this.ctx._('Yes') : this.ctx._('No'));
        const lat = this._data['latency'] as Json | undefined;
        const ms = (v: unknown) => (typeof v === 'number' ? `${F.num(v, 1)} ms` : this.ctx._('no reply'));
        add(this.ctx._('Latency to gateway'), lat ? ms(lat['gateway_ms']) : '…');
        add(`${this.ctx._('Latency to')} ${this.ctx.prefs.str('ping-host')}`, lat ? `${ms(lat['host_ms'])}${lat['method'] === 'tcp' ? ' (TCP)' : ''}` : '…');
        if (this.ctx.prefs.bool('public-ip')) add(this.ctx._('Public IP'), this._data['public_ip'] ? this.privacy(String(this._data['public_ip'])) : '…');
    }

    private async loadUsage(): Promise<void> {
        if (!this.ctx.prefs.bool('usage-enabled')) {
            this._usage = null;
        } else {
            this._usage = await this.ctx.client.getUsage().catch(() => null);
        }
        if (this.isDestroyed) return;
        this.updateCompactUsage();
        if (this.expanded) this.renderUsage();
    }

    private updateCompactUsage(): void {
        const l = this._compactInfo['usage'];
        if (!l) return;
        const u = this._usage;
        if (!this.ctx.prefs.bool('usage-enabled') || !u || u['available'] === false) {
            l.text = '–';
            return;
        }
        const t = u['today'] as Json | undefined;
        const c = u['cycle'] as Json | undefined;
        const todayTot = ((t?.['rx'] as number) ?? 0) + ((t?.['tx'] as number) ?? 0);
        const moTot = ((c?.['rx'] as number) ?? 0) + ((c?.['tx'] as number) ?? 0);
        l.text = `${F.bytes(todayTot, 1)} / ${F.bytes(moTot, 1)}`;
    }

    private renderUsage(): void {
        const b = this._usageBox;
        if (!b) return;
        b.destroy_all_children();
        if (!this.ctx.prefs.bool('usage-enabled')) {
            b.add_child(lbl(this.ctx._('Data usage tracking is off. Turn it on in Settings → Network.'), 'dp-tiny dp-dim', {x_expand: true}));
            return;
        }
        const u = this._usage;
        if (!u || u['available'] === false) {
            b.add_child(lbl(this.ctx._('Not available'), 'dp-small dp-dim'));
            return;
        }
        const t = tabStrip([this.ctx._('Today'), this.ctx._('This month'), this.ctx._('30 days')], i => {
            this._usageTab = i;
            this.renderUsage();
        }, this._usageTab);
        b.add_child(t.box);
        const pick = (o: Json | undefined) => ({rx: (o?.['rx'] as number) ?? 0, tx: (o?.['tx'] as number) ?? 0});
        const total = this._usageTab === 0 ? pick(u['today'] as Json) : this._usageTab === 1 ? pick(u['cycle'] as Json) : (() => {
            const days = (u['last30'] as Json[]) ?? [];
            return {rx: days.reduce((a, d) => a + (d['rx'] as number), 0), tx: days.reduce((a, d) => a + (d['tx'] as number), 0)};
        })();
        const row = hbox(12, {style: 'margin-top: 4px;'});
        const mk = (label: string, v: number) => {
            const c = vbox(0, {x_expand: true});
            c.add_child(lbl(label, 'dp-tiny dp-dim'));
            c.add_child(lbl(F.bytes(v, 1), 'dp-mid'));
            return c;
        };
        row.add_child(mk(`↓ ${this.ctx._('Downloaded')}`, total.rx));
        row.add_child(mk(`↑ ${this.ctx._('Uploaded')}`, total.tx));
        b.add_child(row);
        if (this._usageTab === 1) b.add_child(lbl(`${this.ctx._('Cycle started')} ${(u['cycle'] as Json)['start']}`, 'dp-tiny dp-faint'));
        if (this._usageTab === 2) {
            const days = (u['last30'] as Json[]) ?? [];
            const chart = this.canvas(56, (cr, w, h) => {
                const max = Math.max(1, ...days.map(d => (d['rx'] as number) + (d['tx'] as number)));
                const n = days.length || 1;
                const bw = Math.max(2, w / n - 2);
                days.forEach((d, i) => {
                    const rx = ((d['rx'] as number) / max) * (h - 2);
                    const tx = ((d['tx'] as number) / max) * (h - 2);
                    const x = i * (w / n);
                    setColor(cr, this.palette.accentVivid);
                    cr.rectangle(x, h - rx, bw, rx);
                    cr.fill();
                    setColor(cr, this.palette.warn);
                    cr.rectangle(x, h - rx - tx, bw, tx);
                    cr.fill();
                });
            });
            chart.style = 'margin-top: 4px;';
            b.add_child(chart);
        }
        b.add_child(sep());
        const label = this._confirmReset ? this.ctx._('Click again to erase all totals') : this.ctx._('Reset data usage');
        b.add_child(textButton(label, () => {
            if (!this._confirmReset) {
                this._confirmReset = true;
                this.renderUsage();
                return;
            }
            this._confirmReset = false;
            void this.ctx.client.resetUsage().then(() => this.loadUsage()).catch(() => undefined);
        }, this._confirmReset ? 'dp-primary' : ''));
    }

    onSnapshot(d: Json): void {
        const n = d['net'] as Json | undefined;
        if (!n) return;
        this._data = n;
        const ts = (d['ts'] as number | undefined) ?? Date.now();
        this._rx.push(ts, n['rx_bps'] as number);
        this._tx.push(ts, n['tx_bps'] as number);
        const kind = String(n['kind'] ?? '');
        const det = n['details'] as Json | undefined;
        const w = det?.['wifi'] as Json | undefined;

        if (!n['connected']) {
            this._nameLabel.text = this.ctx._('Not connected');
            this._icon.icon_name = 'network-offline-symbolic';
            this._sigPctLabel.text = '';
        } else if (kind === 'wifi') {
            this._nameLabel.text = w ? (this.ctx.prefs.privacy ? this.ctx._('Wi-Fi') : String(w['ssid'])) : this.ctx._('Wi-Fi');
            this._icon.icon_name = 'network-wireless-symbolic';
            this._sigPctLabel.text = w && typeof w['signal'] === 'number' ? F.pct(w['signal'], 0) : '';
        } else if (kind === 'vpn') {
            this._nameLabel.text = this.ctx._('VPN');
            this._icon.icon_name = 'network-vpn-symbolic';
            this._sigPctLabel.text = '';
        } else {
            this._nameLabel.text = this.ctx._('Ethernet');
            this._icon.icon_name = 'network-wired-symbolic';
            this._sigPctLabel.text = '';
        }

        const vpnOn = !!(det?.['vpn'] as Json | undefined)?.['active'];
        if (vpnOn && !this._vpnChip) {
            this._vpnChip = chip(this.ctx._('VPN'), 'good');
            this.badgeBox.add_child(this._vpnChip);
        } else if (!vpnOn && this._vpnChip) {
            this._vpnChip.destroy();
            this._vpnChip = null;
        }
        const metered = !!det?.['metered'];
        if (metered && !this._meteredChip) {
            this._meteredChip = chip(this.ctx._('Metered'), 'warn');
            this.badgeBox.add_child(this._meteredChip);
        } else if (!metered && this._meteredChip) {
            this._meteredChip.destroy();
            this._meteredChip = null;
        }

        const units = this.ctx.prefs.netUnits;
        this._rxLabel.text = F.speedText(n['rx_bps'] as number, units);
        this._txLabel.text = F.speedText(n['tx_bps'] as number, units);

        const ci = this._compactInfo;
        if (ci['link']) {
            if (w) {
                const rate = w['link_mbps'] ? `${w['link_mbps']} Mb/s` : '';
                ci['link'].text = [w['band'], w['channel'] ? `Ch ${w['channel']}` : '', rate].filter(Boolean).join(' · ') || '–';
            } else {
                ci['link'].text = n['primary'] ? `${n['primary']} · ${kind}` : '–';
            }
        }
        if (ci['ip']) {
            const v4 = (det?.['ipv4'] as string[] | undefined)?.[0];
            const v6 = (det?.['ipv6'] as string[] | undefined)?.[0];
            const cleanAddr = (v4 ?? v6)?.split('/')[0] ?? null;
            const pub = this.ctx.prefs.bool('public-ip') && n['public_ip'] ? String(n['public_ip']) : null;
            ci['ip'].text = pub ? `${this.privacy(cleanAddr)} · ${this.privacy(pub)}` : this.privacy(cleanAddr);
        }
        if (ci['latency']) {
            const lat = n['latency'] as Json | undefined;
            const gw = lat?.['gateway_ms'];
            const host = lat?.['host_ms'];
            const fmt = (v: unknown) => (typeof v === 'number' ? `${F.num(v, v >= 100 ? 0 : 1)}ms` : '–');
            ci['latency'].text = lat ? `${fmt(gw)} / ${fmt(host)}` : '…';
            this.setLevelClass(ci['latency'], level(typeof host === 'number' ? host : null, 80, 200));
        }

        if (this.expanded) this.renderDetailsIfChanged();
        this.repaintAll();
    }

    protected override onExpandedChanged(): void {
        if (this.expanded) this.renderDetails();
        else this._confirmReset = false;
        this.syncUsageTimer();
    }

    protected override refreshAll(): void {
        if (Object.keys(this._data).length > 0 && this._nameLabel) {
            const n = this._data;
            const units = this.ctx.prefs.netUnits;
            this._rxLabel.text = F.speedText(n['rx_bps'] as number, units);
            this._txLabel.text = F.speedText(n['tx_bps'] as number, units);
            const det = n['details'] as Json | undefined;
            const w = det?.['wifi'] as Json | undefined;
            if (n['connected'] && String(n['kind'] ?? '') === 'wifi') {
                this._nameLabel.text = w ? (this.ctx.prefs.privacy ? this.ctx._('Wi-Fi') : String(w['ssid'])) : this.ctx._('Wi-Fi');
            }
            const ci = this._compactInfo;
            if (ci['ip']) {
                const v4 = (det?.['ipv4'] as string[] | undefined)?.[0];
                const v6 = (det?.['ipv6'] as string[] | undefined)?.[0];
                const cleanAddr = (v4 ?? v6)?.split('/')[0] ?? null;
                const pub = this.ctx.prefs.bool('public-ip') && n['public_ip'] ? String(n['public_ip']) : null;
                ci['ip'].text = pub ? `${this.privacy(cleanAddr)} · ${this.privacy(pub)}` : this.privacy(cleanAddr);
            }
            if (this.expanded) this.renderDetailsIfChanged();
        }
        this.repaintAll();
        this.updateCompactUsage();
    }
}
