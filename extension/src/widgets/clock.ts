/** Time & Date widget: digital or analog clock, month calendar and world clocks. */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import St from 'gi://St';
import type {Json} from '../daemonClient.js';
import {setColor} from '../draw.js';
import type {WidgetRecord} from '../settings.js';
import {rgba} from '../theme/tokens.js';
import {WidgetBase} from './base.js';
import type {WidgetContext} from './context.js';
import {heading, hbox, iconButton, lbl, vbox} from './kit.js';

interface WorldClock {
    name: string;
    tz: GLib.TimeZone;
}

function localeTag(): string {
    const n = GLib.get_language_names().find(x => x !== 'C' && x !== 'POSIX') ?? 'en-US';
    return n.split('.')[0]?.replace('_', '-') ?? 'en-US';
}

export class ClockWidget extends WidgetBase {
    private _wall: GnomeDesktop.WallClock | null = null;
    private _wallIds: number[] = [];
    private _sec = 0;
    private _ifaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    private _ifaceId = 0;
    private _timeLabel!: St.Label;
    private _dateLabel!: St.Label;
    private _face: St.DrawingArea | null = null;
    private _monthLabel!: St.Label;
    private _grid!: St.BoxLayout;
    private _worldBox!: St.BoxLayout;
    private _viewYear = 0;
    private _viewMonth = 0;
    private _world: WorldClock[] = [];
    private _worldBuilt = false;

    constructor(ctx: WidgetContext, rec: WidgetRecord) {
        super(ctx, rec);
        const now = GLib.DateTime.new_now_local();
        this._viewYear = now.get_year();
        this._viewMonth = now.get_month();
    }

    get title(): string {
        return this.ctx._('Time & Date');
    }

    topics(): string[] {
        return [];
    }

    override start(): void {
        // The clock runs entirely inside the shell process; no daemon subscription is needed.
        this._wall = new GnomeDesktop.WallClock();
        this._wallIds.push(this._wall.connect('notify::clock', () => this.tick()));
        this._wallIds.push(this._wall.connect('notify::timezone', () => this.tick()));
        this._ifaceId = this._ifaceSettings.connect('changed::clock-format', () => this.tick());
        this.armSeconds();
        this.tick();
    }

    protected override subscribeData(): void {
        // The clock needs no daemon data.
    }

    override pause(): void {
        if (this._sec) GLib.source_remove(this._sec);
        this._sec = 0;
    }

    override resume(): void {
        this.armSeconds();
        this.tick();
    }

    override destroy(): void {
        if (this._wall) for (const id of this._wallIds) this._wall.disconnect(id);
        this._wallIds = [];
        this._wall = null;
        if (this._ifaceId) this._ifaceSettings.disconnect(this._ifaceId);
        this._ifaceId = 0;
        if (this._sec) GLib.source_remove(this._sec);
        this._sec = 0;
        super.destroy();
    }

    private get analog(): boolean {
        return this.optStr('style', 'digital') === 'analog';
    }

    private get showSeconds(): boolean {
        return this.optBool('seconds', false);
    }

    private get hour12(): boolean {
        const m = this.optStr('hour-format', 'system');
        if (m === '12') return true;
        if (m === '24') return false;
        return this._ifaceSettings.get_string('clock-format') === '12h';
    }

    /** One timer aligned to the next full second, only while seconds are visible. */
    private armSeconds(): void {
        if (this._sec) {
            GLib.source_remove(this._sec);
            this._sec = 0;
        }
        if (!(this.showSeconds || (this.analog && this.optBool('second-hand', true)))) return;
        const now = GLib.get_real_time();
        const wait = Math.max(5, Math.round((1_000_000 - (now % 1_000_000)) / 1000));
        this._sec = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
            this._sec = 0;
            this.tick();
            this.armSeconds();
            return GLib.SOURCE_REMOVE;
        });
    }

    protected buildCompact(box: St.BoxLayout): void {
        const col = vbox(0, {y_align: Clutter.ActorAlign.CENTER, y_expand: true});
        if (this.analog) {
            const row = hbox(14, {y_align: Clutter.ActorAlign.CENTER, y_expand: true});
            this._face = this.canvas(80, (cr, w, h) => this.drawFace(cr, w, h), false);
            this._face.set_size(Math.min(this.record.h - 56, 96), Math.min(this.record.h - 56, 96));
            row.add_child(this._face);
            const side = vbox(1, {y_align: Clutter.ActorAlign.CENTER});
            this._timeLabel = lbl('', 'dp-mid');
            this._dateLabel = lbl('', 'dp-small dp-dim');
            side.add_child(this._timeLabel);
            side.add_child(this._dateLabel);
            row.add_child(side);
            col.add_child(row);
        } else {
            this._timeLabel = lbl('', this.record.w >= 300 ? 'dp-big' : 'dp-big-s', {x_align: Clutter.ActorAlign.START});
            this._dateLabel = lbl('', 'dp-small dp-dim', {x_align: Clutter.ActorAlign.START});
            col.add_child(this._timeLabel);
            col.add_child(this._dateLabel);
        }
        box.add_child(col);
    }

    protected buildDetail(box: St.BoxLayout): void {
        const head = hbox(6, {style: 'margin-top: 6px;'});
        this._monthLabel = lbl('', 'dp-mid', {x_expand: true});
        head.add_child(this._monthLabel);
        head.add_child(iconButton('go-previous-symbolic', () => this.shiftMonth(-1), 14));
        head.add_child(iconButton('go-next-symbolic', () => this.shiftMonth(1), 14));
        box.add_child(head);
        this._grid = vbox(2, {style: 'margin-top: 6px;'});
        box.add_child(this._grid);
        box.add_child(heading(this.ctx._('World clocks')));
        this._worldBox = vbox(4);
        box.add_child(this._worldBox);
        this.renderMonth();
    }

    private shiftMonth(delta: number): void {
        let m = this._viewMonth + delta;
        let y = this._viewYear;
        if (m < 1) {
            m = 12;
            y--;
        } else if (m > 12) {
            m = 1;
            y++;
        }
        this._viewMonth = m;
        this._viewYear = y;
        this.renderMonth();
    }

    private weekStart(): number {
        // 0 = Sunday … 6 = Saturday
        try {
            const loc = new Intl.Locale(localeTag()) as Intl.Locale & {getWeekInfo?: () => {firstDay: number}; weekInfo?: {firstDay: number}};
            const info = loc.getWeekInfo?.() ?? loc.weekInfo;
            if (info) return info.firstDay % 7; // ISO: 1 = Monday … 7 = Sunday
        } catch {
            // fall back below
        }
        return localeTag().startsWith('en-US') ? 0 : 1;
    }

    private renderMonth(): void {
        const tag = localeTag();
        const first = GLib.DateTime.new_local(this._viewYear, this._viewMonth, 1, 0, 0, 0);
        if (!first) return;
        const ms = new Date(this._viewYear, this._viewMonth - 1, 1);
        this._monthLabel.text = new Intl.DateTimeFormat(tag, {month: 'long', year: 'numeric'}).format(ms);
        this._grid.destroy_all_children();
        const ws = this.weekStart();
        const dayNames = new Intl.DateTimeFormat(tag, {weekday: 'narrow'});
        const hdr = hbox(0);
        for (let i = 0; i < 7; i++) {
            const d = new Date(2023, 0, 1 + ((ws + i) % 7)); // 2023-01-01 is a Sunday
            hdr.add_child(lbl(dayNames.format(d), 'dp-tiny dp-dim', {x_expand: true, x_align: Clutter.ActorAlign.FILL, style: 'width: 34px; text-align: center;'}));
        }
        this._grid.add_child(hdr);
        const dow = first.get_day_of_week() % 7; // GLib: 1 = Monday … 7 = Sunday → 0 = Sunday
        const lead = (dow - ws + 7) % 7;
        const days = new Date(this._viewYear, this._viewMonth, 0).getDate();
        const today = GLib.DateTime.new_now_local();
        const accent = this.palette.accentVivid;
        let day = 1 - lead;
        while (day <= days) {
            const row = hbox(0);
            for (let i = 0; i < 7; i++, day++) {
                const inMonth = day >= 1 && day <= days;
                const isToday = inMonth && today.get_year() === this._viewYear && today.get_month() === this._viewMonth && today.get_day_of_month() === day;
                const l = lbl(inMonth ? String(day) : '', 'dp-small dp-num', {
                    x_expand: true,
                    x_align: Clutter.ActorAlign.FILL,
                    style: `width: 34px; min-height: 28px; text-align: center; border-radius: 99px;${isToday ? ` background-color: ${rgba(accent)}; color: ${this.palette.dark ? 'rgba(10,10,14,0.95)' : 'white'}; font-weight: 700;` : ''}`,
                });
                row.add_child(l);
            }
            this._grid.add_child(row);
        }
    }

    private async loadWorldClocks(): Promise<void> {
        const out: WorldClock[] = [];
        const custom = this.optStr('world-clocks', '').split(',').map(x => x.trim()).filter(Boolean);
        if (custom.length) {
            for (const c of custom) {
                const [name, id] = c.includes('=') ? c.split('=').map(x => x.trim()) : [c.split('/').pop()?.replace('_', ' ') ?? c, c];
                const tz = GLib.TimeZone.new_identifier(id ?? c);
                if (tz) out.push({name: name ?? c, tz});
            }
        } else {
            try {
                const {default: GWeather} = await import('gi://GWeather?version=4.0');
                const s = new Gio.Settings({schema_id: 'org.gnome.shell.world-clocks'});
                const v = s.get_value('locations').deepUnpack() as unknown[];
                for (const item of v) {
                    const loc = GWeather.Location.deserialize(item);
                    const tzid = loc?.get_timezone()?.get_tzid();
                    if (loc && tzid) {
                        const tz = GLib.TimeZone.new_identifier(tzid);
                        if (tz) out.push({name: loc.get_city_name(), tz});
                    }
                }
            } catch {
                // GNOME Clocks locations are optional
            }
        }
        this._world = out;
        this._worldBuilt = true;
    }

    private renderWorld(): void {
        if (!this._worldBox) return;
        if (!this._worldBuilt) {
            void this.loadWorldClocks().then(() => {
                this.renderWorld();
            });
            return;
        }
        this._worldBox.destroy_all_children();
        if (!this._world.length) {
            this._worldBox.add_child(lbl(this.ctx._('No world clocks. Add cities in GNOME Clocks or list time zones in this widget’s settings.'), 'dp-tiny dp-dim', {x_expand: true}));
            return;
        }
        const now = GLib.DateTime.new_now_utc();
        const local = GLib.DateTime.new_now_local();
        for (const w of this._world) {
            const t = now.to_timezone(w.tz);
            if (!t) continue;
            const diffDays = t.get_day_of_year() - local.get_day_of_year() + (t.get_year() - local.get_year()) * 366;
            const day = diffDays === 0 ? this.ctx._('Today') : diffDays > 0 ? this.ctx._('Tomorrow') : this.ctx._('Yesterday');
            const row = hbox(8);
            const col = vbox(0, {x_expand: true});
            col.add_child(lbl(w.name, 'dp-small'));
            col.add_child(lbl(day, 'dp-tiny dp-dim'));
            row.add_child(col);
            row.add_child(lbl(this.fmtTime(t.get_hour(), t.get_minute()), 'dp-mid'));
            this._worldBox.add_child(row);
        }
    }

    private fmtTime(h: number, m: number, s?: number): string {
        const mm = String(m).padStart(2, '0');
        const ss = s === undefined ? '' : `:${String(s).padStart(2, '0')}`;
        if (this.hour12) {
            const hh = h % 12 === 0 ? 12 : h % 12;
            return `${hh}:${mm}${ss} ${h < 12 ? 'AM' : 'PM'}`;
        }
        return `${String(h).padStart(2, '0')}:${mm}${ss}`;
    }

    private tick(): void {
        const now = GLib.DateTime.new_now_local();
        const tag = localeTag();
        if (this._timeLabel) {
            this._timeLabel.text = this.fmtTime(now.get_hour(), now.get_minute(), this.showSeconds ? now.get_second() : undefined);
        }
        if (this._dateLabel) {
            const d = new Date();
            let text = new Intl.DateTimeFormat(tag, this.record.w >= 300 ? {weekday: 'long', day: 'numeric', month: 'long'} : {weekday: 'short', day: 'numeric', month: 'short'}).format(d);
            if (this.optBool('week-number', false)) text += ` · ${this.ctx._('Week')} ${now.get_week_of_year()}`;
            this._dateLabel.text = text;
        }
        this._face?.queue_repaint();
        if (this.expanded) {
            this.renderWorld();
            if (this._viewYear === now.get_year() && this._viewMonth === now.get_month()) this.renderMonth();
        }
    }

    private drawFace(cr: import('../draw.js').Ctx, w: number, h: number): void {
        const cx = w / 2;
        const cy = h / 2;
        const r = Math.min(w, h) / 2 - 3;
        const now = GLib.DateTime.new_now_local();
        const sec = now.get_second() + now.get_microsecond() / 1e6;
        const min = now.get_minute() + sec / 60;
        const hour = (now.get_hour() % 12) + min / 60;
        setColor(cr, this.palette.track);
        cr.setLineWidth(1.5);
        cr.arc(cx, cy, r, 0, Math.PI * 2);
        cr.stroke();
        for (let i = 0; i < 12; i++) {
            const a = (i / 12) * Math.PI * 2;
            const len = i % 3 === 0 ? 6 : 3;
            setColor(cr, this.palette.textDim);
            cr.setLineWidth(i % 3 === 0 ? 2 : 1);
            cr.moveTo(cx + Math.sin(a) * (r - len), cy - Math.cos(a) * (r - len));
            cr.lineTo(cx + Math.sin(a) * (r - 1), cy - Math.cos(a) * (r - 1));
            cr.stroke();
        }
        const hand = (frac: number, len: number, width: number, c: import('../theme/tokens.js').Color) => {
            const a = frac * Math.PI * 2;
            setColor(cr, c);
            cr.setLineWidth(width);
            cr.setLineCap(1);
            cr.moveTo(cx - Math.sin(a) * 4, cy + Math.cos(a) * 4);
            cr.lineTo(cx + Math.sin(a) * len, cy - Math.cos(a) * len);
            cr.stroke();
        };
        hand(hour / 12, r * 0.5, 3, this.palette.text);
        hand(min / 60, r * 0.76, 2.2, this.palette.text);
        if (this.optBool('second-hand', true)) {
            const smooth = this.optBool('smooth-seconds', false);
            hand((smooth ? sec : Math.floor(sec)) / 60, r * 0.86, 1.2, this.palette.accentVivid);
        }
        setColor(cr, this.palette.accentVivid);
        cr.arc(cx, cy, 2.6, 0, Math.PI * 2);
        cr.fill();
    }

    onSnapshot(_d: Json): void {
        // no daemon data
    }

    override onOptionsChanged(): void {
        this.armSeconds();
        this.tick();
        super.onOptionsChanged();
    }

    protected override onExpandedChanged(): void {
        if (this.expanded) {
            const now = GLib.DateTime.new_now_local();
            this._viewYear = now.get_year();
            this._viewMonth = now.get_month();
            this.renderMonth();
            this.renderWorld();
        }
    }

    protected override refreshAll(): void {
        this.repaintAll();
        if (this._grid) this.renderMonth();
    }
}
