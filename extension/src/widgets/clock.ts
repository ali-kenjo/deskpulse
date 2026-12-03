/**
 * Time & Date widget: digital or analog clock, a month calendar beside it (wide cards) or under it (narrow, tall
 * cards), and world clocks. The layout is worked out once per build from the card size (a resize rebuilds the widget).
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import St from 'gi://St';
import type {Json} from '../daemonClient.js';
import {setColor, type Ctx} from '../draw.js';
import type {WidgetRecord} from '../settings.js';
import {rgba, type Color} from '../theme/tokens.js';
import {WidgetBase} from './base.js';
import type {WidgetContext} from './context.js';
import {chip, heading, hbox, iconButton, lbl, textButton, vbox} from './kit.js';

interface WorldClock {
    name: string;
    tz: GLib.TimeZone;
}

/** How the compact card is laid out. */
interface Plan {
    /** side: clock left, calendar right · stack: calendar under the clock · plain: no calendar */
    mode: 'side' | 'stack' | 'plain';
    cellW: number;
    cellH: number;
    /** digital time size in pt (0 for the analog face in side mode) */
    timePt: number;
    /** analog face diameter in px (0 for digital) */
    face: number;
    worldRows: number;
    /** space between the clock column and the calendar in side mode */
    gap: number;
}

// Card geometry from base.ts: body padding 16 px left and right, 14 px top and bottom, plus the header row.
const PAD_X = 32;
const PAD_Y = 46;
/** month title, weekday row and the spacing above the day grid */
const CAL_HEAD = 40;
const LINE = 16;
const WORLD_ROW = 18;
/** seconds and AM/PM are drawn smaller, on the same baseline */
const SECONDS_SCALE = 0.5;
const AMPM_SCALE = 0.42;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const pad2 = (n: number): string => String(n).padStart(2, '0');

function localeTag(): string {
    const n = GLib.get_language_names().find(x => x !== 'C' && x !== 'POSIX') ?? 'en-US';
    return n.split('.')[0]?.replace('_', '-') ?? 'en-US';
}

/** First day of the week and the weekend days, as JS day numbers (0 = Sunday). */
function weekInfo(): {start: number; weekend: Set<number>} {
    try {
        type Info = {firstDay: number; weekend?: number[]};
        const loc = new Intl.Locale(localeTag()) as Intl.Locale & {getWeekInfo?: () => Info; weekInfo?: Info};
        const info = loc.getWeekInfo?.() ?? loc.weekInfo;
        if (info) return {start: info.firstDay % 7, weekend: new Set((info.weekend ?? [6, 7]).map(d => d % 7))};
    } catch {
        // fall back below
    }
    return {start: localeTag().startsWith('en-US') ? 0 : 1, weekend: new Set([0, 6])};
}

/** −1, 0 or 1: is `a` on the day before, the same day as, or the day after `b`? */
function dayDiff(a: GLib.DateTime, b: GLib.DateTime): number {
    return Math.sign(a.get_year() * 1000 + a.get_day_of_year() - (b.get_year() * 1000 + b.get_day_of_year()));
}

export class ClockWidget extends WidgetBase {
    private _wall: GnomeDesktop.WallClock | null = null;
    private _wallIds: number[] = [];
    private _sec = 0;
    private _ifaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    private _ifaceId = 0;
    private _plan: Plan = {mode: 'plain', cellW: 0, cellH: 0, timePt: 0, face: 0, worldRows: 0, gap: 0};
    private _clockBlock: St.BoxLayout | null = null;
    private _timeLabel: St.Label | null = null;
    private _dayLabel: St.Label | null = null;
    private _dateLabel: St.Label | null = null;
    private _daySig = '';
    private _tzChip: St.Label | null = null;
    private _face: St.DrawingArea | null = null;
    private _calCol: St.BoxLayout | null = null;
    private _calSig = '';
    private _worldBox: St.BoxLayout | null = null;
    private _worldMinute = -1;
    private _monthLabel: St.Label | null = null;
    private _todayButton: St.Button | null = null;
    private _grid: St.BoxLayout | null = null;
    private _gridSig = '';
    private _detailWorld: St.BoxLayout | null = null;
    private _detailWorldMinute = -1;
    private _viewYear = 0;
    private _viewMonth = 0;
    private _world: WorldClock[] = [];
    private _worldBuilt = false;
    private _worldLoading = false;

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
        this._wall = new GnomeDesktop.WallClock();
        this._wallIds.push(this._wall.connect('notify::clock', () => this.tick()));
        this._wallIds.push(this._wall.connect('notify::timezone', () => this.tick(true)));
        this._ifaceId = this._ifaceSettings.connect('changed::clock-format', () => this.tick(true));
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

    private get smoothSweep(): boolean {
        return this.analog && this.optBool('second-hand', true) && this.optBool('smooth-seconds', false) && this.ctx.theme.animationsEnabled;
    }

    private get hour12(): boolean {
        const m = this.optStr('hour-format', 'system');
        if (m === '12') return true;
        if (m === '24') return false;
        return this._ifaceSettings.get_string('clock-format') === '12h';
    }

    /** Aligned 1 Hz timer for seconds, or 20 fps sweep when smooth analog second hand is enabled. */
    private armSeconds(): void {
        if (this._sec) {
            GLib.source_remove(this._sec);
            this._sec = 0;
        }
        if (this.smoothSweep) {
            let lastSecond = -1;
            this._sec = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
                if (this.showSeconds) {
                    const s = GLib.DateTime.new_now_local().get_second();
                    if (s !== lastSecond) {
                        lastSecond = s;
                        this.tick();
                    }
                }
                this._face?.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
            return;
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

    // ------------------------------------------------------------ layout

    /** Width of the time text in em: tabular digits ≈ 0.6 em, a colon ≈ 0.3 em; seconds and AM/PM are smaller. */
    private timeEm(): number {
        let em = 4 * 0.6 + 0.3;
        if (this.showSeconds) em += (0.3 + 2 * 0.6) * SECONDS_SCALE;
        if (this.hour12) em += 1.7 * AMPM_SCALE;
        return em;
    }

    private fitTimePt(width: number, height: number): number {
        const byWidth = width / this.timeEm() / 1.333;
        const byHeight = height / 1.333 / 1.22;
        return clamp(Math.floor(Math.min(byWidth, byHeight)), 12, 34);
    }

    private static timeHeight(pt: number): number {
        return Math.ceil(pt * 1.333 * 1.22);
    }

    private plan(): Plan {
        const cw = this.record.w - PAD_X;
        const ch = this.record.h - PAD_Y;
        const world = this.optBool('show-world-clocks', true);
        const cal = this.optBool('show-calendar', true);

        if (cal && cw >= 236 && ch >= 120) {
            // Wide card: the calendar fills the right side from top to bottom.
            const gap = cw >= 300 ? 16 : 12;
            const cellW = clamp(Math.floor((cw * 0.55) / 7), 15, 34);
            const cellH = clamp(Math.floor((ch - CAL_HEAD) / 6), Math.max(14, cellW - 5), cellW + 6);
            const left = cw - cellW * 7 - gap;
            if (this.analog) {
                const face = clamp(Math.min(left, ch - 2 * LINE - 10), 44, 124);
                const worldRows = world ? clamp(Math.floor((ch - face - 2 * LINE - 22) / WORLD_ROW), 0, 3) : 0;
                return {mode: 'side', cellW, cellH, timePt: 0, face, worldRows, gap};
            }
            const timePt = this.fitTimePt(left, ch - 2 * LINE);
            const worldRows = world ? clamp(Math.floor((ch - ClockWidget.timeHeight(timePt) - 2 * LINE - 16) / WORLD_ROW), 0, 3) : 0;
            return {mode: 'side', cellW, cellH, timePt, face: 0, worldRows, gap};
        }

        // Clock on top, then the calendar when it fits, then world clocks.
        let face = 0;
        let timePt = 0;
        let top: number;
        if (this.analog) {
            face = clamp(Math.floor(Math.min(ch - 4, cw * 0.4)), 40, cal ? 72 : 88);
            timePt = 13;
            top = face;
        } else {
            timePt = this.fitTimePt(cw, Math.min(ch - LINE, 60));
            top = ClockWidget.timeHeight(timePt) + LINE;
        }
        if (cal) {
            const avail = ch - top - 10 - CAL_HEAD;
            const cellW = clamp(Math.floor(cw / 7), 14, 32);
            const rowH = Math.floor(avail / 6);
            if (rowH >= 14) {
                const cellH = Math.min(rowH, cellW + 4);
                const worldRows = world ? clamp(Math.floor((avail - 6 * cellH - 12) / WORLD_ROW), 0, 3) : 0;
                return {mode: 'stack', cellW, cellH, timePt, face, worldRows, gap: 0};
            }
        }
        const worldRows = world ? clamp(Math.floor((ch - top - 12) / WORLD_ROW), 0, 4) : 0;
        return {mode: 'plain', cellW: 0, cellH: 0, timePt, face, worldRows, gap: 0};
    }

    protected buildCompact(box: St.BoxLayout): void {
        const p = (this._plan = this.plan());
        this._tzChip = chip('');
        this.badgeBox.add_child(this._tzChip);
        this._clockBlock = this.buildClockBlock(p);

        if (p.mode === 'side') {
            const row = hbox(p.gap, {y_expand: true});
            const left = vbox(0, {x_expand: true, y_expand: true});
            left.add_child(this._clockBlock);
            if (p.worldRows) {
                this._worldBox = vbox(3, {style_class: 'dp-section', visible: false, y_align: Clutter.ActorAlign.END});
                left.add_child(this._worldBox);
            }
            row.add_child(left);
            this._calCol = vbox(0, {x_expand: false, y_align: Clutter.ActorAlign.START});
            row.add_child(this._calCol);
            box.add_child(row);
            return;
        }
        const col = vbox(0, {y_expand: true});
        col.add_child(this._clockBlock);
        if (p.mode === 'stack') {
            this._calCol = vbox(0, {x_expand: false, x_align: Clutter.ActorAlign.CENTER, style: 'margin-top: 10px;'});
            col.add_child(this._calCol);
        }
        if (p.worldRows) {
            this._worldBox = vbox(3, {style_class: 'dp-section', visible: false});
            col.add_child(this._worldBox);
        }
        box.add_child(col);
    }

    private buildClockBlock(p: Plan): St.BoxLayout {
        const block = vbox(1, {x_expand: true});
        const timeStyle = (pt: number) => `font-size: ${pt}pt; letter-spacing: ${(-pt * 0.03).toFixed(1)}px;`;

        if (this.analog && p.mode === 'side') {
            this._face = this.canvas(p.face, (cr, w, h) => this.drawFace(cr, w, h), false);
            this._face.set_size(p.face, p.face);
            this._face.x_align = Clutter.ActorAlign.START;
            block.add_child(this._face);
            this._dayLabel = lbl('', 'dp-clock-day', {x_align: Clutter.ActorAlign.START, style: 'margin-top: 8px;'}, true);
            this._dateLabel = lbl('', 'dp-small dp-dim', {x_align: Clutter.ActorAlign.START}, true);
            block.add_child(this._dayLabel);
            block.add_child(this._dateLabel);
        } else if (this.analog) {
            const row = hbox(12, {y_align: Clutter.ActorAlign.CENTER});
            this._face = this.canvas(p.face, (cr, w, h) => this.drawFace(cr, w, h), false);
            this._face.set_size(p.face, p.face);
            row.add_child(this._face);
            const side = vbox(1, {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            this._timeLabel = lbl('', 'dp-clock-time', {x_align: Clutter.ActorAlign.START, style: timeStyle(p.timePt)});
            this._dateLabel = lbl('', 'dp-small dp-dim', {x_align: Clutter.ActorAlign.START}, true);
            side.add_child(this._timeLabel);
            side.add_child(this._dateLabel);
            row.add_child(side);
            block.add_child(row);
        } else {
            this._timeLabel = lbl('', 'dp-clock-time', {x_align: Clutter.ActorAlign.START, style: timeStyle(p.timePt)});
            block.add_child(this._timeLabel);
            if (p.mode === 'side') {
                this._dayLabel = lbl('', 'dp-clock-day', {x_align: Clutter.ActorAlign.START, style: 'margin-top: 2px;'}, true);
                block.add_child(this._dayLabel);
            }
            this._dateLabel = lbl('', 'dp-small dp-dim', {x_align: Clutter.ActorAlign.START}, true);
            block.add_child(this._dateLabel);
        }
        if (p.mode === 'side') {
            // Centred beside the calendar; moves to the top once world clocks fill the bottom of the column.
            block.y_expand = true;
            block.y_align = Clutter.ActorAlign.CENTER;
        }
        return block;
    }

    protected buildDetail(box: St.BoxLayout): void {
        const head = hbox(6, {style: 'margin-top: 8px;'});
        this._monthLabel = lbl('', 'dp-mid', {x_expand: true});
        head.add_child(this._monthLabel);
        this._todayButton = textButton(this.ctx._('Today'), () => {
            const now = GLib.DateTime.new_now_local();
            this._viewYear = now.get_year();
            this._viewMonth = now.get_month();
            this.renderMonth(true);
        });
        this._todayButton.y_align = Clutter.ActorAlign.CENTER;
        head.add_child(this._todayButton);
        head.add_child(iconButton('go-previous-symbolic', () => this.shiftMonth(-1), 14));
        head.add_child(iconButton('go-next-symbolic', () => this.shiftMonth(1), 14));
        box.add_child(head);
        this._grid = vbox(0, {x_expand: false, x_align: Clutter.ActorAlign.CENTER, style: 'margin-top: 8px;'});
        box.add_child(this._grid);
        box.add_child(heading(this.ctx._('World clocks')));
        this._detailWorld = vbox(8);
        box.add_child(this._detailWorld);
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
        this.renderMonth(true);
    }

    // ------------------------------------------------------------ calendar

    /** A fixed-size box with its child centred: keeps the calendar columns straight. */
    private static cell(w: number, h: number, child: St.Widget): St.Bin {
        child.x_expand = true;
        child.y_expand = true;
        child.x_align = Clutter.ActorAlign.CENTER;
        child.y_align = Clutter.ActorAlign.CENTER;
        return new St.Bin({width: w, height: h, child});
    }

    /** Month grid with six rows (the card keeps its shape from month to month); neighbour-month days are faint. */
    private renderCalendar(target: St.BoxLayout, year: number, month: number, cellW: number, cellH: number, title: boolean): void {
        target.destroy_all_children();
        const tag = localeTag();
        const {start, weekend} = weekInfo();
        const today = GLib.DateTime.new_now_local();
        const thisMonth = today.get_year() === year && today.get_month() === month;
        const accent = this.palette.accentVivid;
        const fit = Math.min(cellW, cellH);
        const numPt = fit >= 32 ? 10 : fit >= 26 ? 9 : fit >= 22 ? 8.5 : fit >= 19 ? 8 : 7.5;

        if (title) {
            const head = hbox(5, {x_expand: false, style: 'margin-bottom: 6px; padding-left: 2px;'});
            const first = new Date(year, month - 1, 1);
            head.add_child(lbl(new Intl.DateTimeFormat(tag, {month: 'long'}).format(first), 'dp-cal-month'));
            head.add_child(lbl(String(year), 'dp-cal-month dp-faint'));
            target.add_child(head);
        }

        const names = new Intl.DateTimeFormat(tag, {weekday: cellW >= 19 ? 'short' : 'narrow'});
        const hdr = hbox(0, {x_expand: false, style: 'margin-bottom: 2px;'});
        for (let i = 0; i < 7; i++) {
            const dow = (start + i) % 7;
            // 1 January 2023 was a Sunday; "Mon"/"Mo." become "Mo".
            const name = names.format(new Date(2023, 0, 1 + dow)).replace(/\.$/, '').slice(0, 2);
            const todayCol = thisMonth && today.get_day_of_week() % 7 === dow;
            const l = lbl(name, `dp-cal-wd${todayCol ? '' : weekend.has(dow) ? ' dp-faint' : ' dp-dim'}`);
            if (todayCol) l.style = `color: ${rgba(accent)};`;
            hdr.add_child(ClockWidget.cell(cellW, 14, l));
        }
        target.add_child(hdr);

        const lead = (new Date(year, month - 1, 1).getDay() - start + 7) % 7;
        for (let r = 0; r < 6; r++) {
            const row = hbox(0, {x_expand: false});
            for (let c = 0; c < 7; c++) {
                const d = new Date(year, month - 1, 1 - lead + r * 7 + c);
                const inMonth = d.getMonth() === month - 1;
                const isToday = d.getFullYear() === today.get_year() && d.getMonth() + 1 === today.get_month() && d.getDate() === today.get_day_of_month();
                const cls = !inMonth ? 'dp-num dp-cal-out' : weekend.has(d.getDay()) ? 'dp-num dp-dim' : 'dp-num';
                const l = lbl(String(d.getDate()), cls, {style: `font-size: ${numPt}pt;`});
                if (!isToday) {
                    row.add_child(ClockWidget.cell(cellW, cellH, l));
                    continue;
                }
                const dia = Math.min(cellW, cellH) - 2;
                l.style = `font-size: ${numPt}pt; font-weight: 700; color: ${this.palette.dark ? 'rgba(10,10,14,0.95)' : 'white'};`;
                const dot = new St.Bin({width: dia, height: dia, style: `border-radius: ${dia / 2}px; background-color: ${rgba(accent)};`});
                dot.set_child(l);
                l.x_expand = l.y_expand = true;
                l.x_align = l.y_align = Clutter.ActorAlign.CENTER;
                row.add_child(ClockWidget.cell(cellW, cellH, dot));
            }
            target.add_child(row);
        }
    }

    private renderMiniCalendar(now: GLib.DateTime, force = false): void {
        if (!this._calCol) return;
        const sig = `${now.get_year()}-${now.get_month()}-${now.get_day_of_month()}-${this.palette.dark}-${rgba(this.palette.accentVivid)}`;
        if (!force && sig === this._calSig) return;
        this._calSig = sig;
        this.renderCalendar(this._calCol, now.get_year(), now.get_month(), this._plan.cellW, this._plan.cellH, true);
    }

    private renderMonth(force = false): void {
        if (!this._grid || !this._monthLabel) return;
        const now = GLib.DateTime.new_now_local();
        const sig = `${this._viewYear}-${this._viewMonth}-${now.get_day_of_month()}-${this.palette.dark}-${rgba(this.palette.accentVivid)}`;
        if (!force && sig === this._gridSig) return;
        this._gridSig = sig;
        const ms = new Date(this._viewYear, this._viewMonth - 1, 1);
        this._monthLabel.text = new Intl.DateTimeFormat(localeTag(), {month: 'long', year: 'numeric'}).format(ms);
        if (this._todayButton) this._todayButton.visible = this._viewYear !== now.get_year() || this._viewMonth !== now.get_month();
        const {w} = this.logicalSize();
        const cellW = clamp(Math.floor((w - PAD_X - 6) / 7), 30, 46);
        this.renderCalendar(this._grid, this._viewYear, this._viewMonth, cellW, 34, false);
    }

    // ------------------------------------------------------------ world clocks

    private async loadWorldClocks(): Promise<void> {
        const out: WorldClock[] = [];
        const custom = this.optStr('world-clocks', '').split(',').map(x => x.trim()).filter(Boolean);
        if (custom.length) {
            for (const c of custom) {
                const [name, id] = c.includes('=') ? c.split('=').map(x => x.trim()) : [c.split('/').pop()?.replace(/_/g, ' ') ?? c, c];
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

    /** Loads the world clocks once, then calls `then` (again) with them. */
    private withWorld(then: () => void): boolean {
        if (this._worldBuilt) return true;
        if (!this._worldLoading) {
            this._worldLoading = true;
            void this.loadWorldClocks().finally(() => {
                this._worldLoading = false;
                if (!this.isDestroyed) then();
            });
        }
        return false;
    }

    private worldTime(t: GLib.DateTime, local: GLib.DateTime): string {
        const d = dayDiff(t, local);
        const mark = d ? `<span size="70%" fgalpha="55%"> ${d > 0 ? '+1' : '−1'}</span>` : '';
        return `${this.fmtTime(t.get_hour(), t.get_minute())}${mark}`;
    }

    private renderMiniWorld(now: GLib.DateTime, force = false): void {
        if (!this._worldBox) return;
        if (!this.withWorld(() => this.renderMiniWorld(GLib.DateTime.new_now_local(), true))) return;
        const minute = now.get_hour() * 60 + now.get_minute();
        if (!force && minute === this._worldMinute) return;
        this._worldMinute = minute;
        this._worldBox.destroy_all_children();
        const shown = this._world.length > 0 && !this.expanded;
        this._worldBox.visible = shown;
        if (this._plan.mode === 'side' && this._clockBlock) this._clockBlock.y_align = shown ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER;
        const utc = GLib.DateTime.new_now_utc();
        for (const w of this._world.slice(0, this._plan.worldRows)) {
            const t = utc.to_timezone(w.tz);
            if (!t) continue;
            const row = hbox(6);
            row.add_child(lbl(w.name, 'dp-tiny dp-dim', {x_expand: true}, true));
            const time = lbl('', 'dp-small dp-num', {x_align: Clutter.ActorAlign.END});
            time.clutter_text.set_markup(this.worldTime(t, now));
            row.add_child(time);
            this._worldBox.add_child(row);
        }
    }

    private renderWorld(force = false): void {
        if (!this._detailWorld) return;
        if (!this.withWorld(() => this.renderWorld(true))) return;
        const local = GLib.DateTime.new_now_local();
        const minute = local.get_hour() * 60 + local.get_minute();
        if (!force && minute === this._detailWorldMinute) return;
        this._detailWorldMinute = minute;
        this._detailWorld.destroy_all_children();
        if (!this._world.length) {
            this._detailWorld.add_child(lbl(this.ctx._('No world clocks. Add cities in GNOME Clocks or list time zones in this widget’s settings.'), 'dp-tiny dp-dim', {x_expand: true}));
            return;
        }
        const utc = GLib.DateTime.new_now_utc();
        for (const w of this._world) {
            const t = utc.to_timezone(w.tz);
            if (!t) continue;
            const d = dayDiff(t, local);
            const day = d === 0 ? this.ctx._('Today') : d > 0 ? this.ctx._('Tomorrow') : this.ctx._('Yesterday');
            const offH = (Number(t.get_utc_offset()) - Number(local.get_utc_offset())) / 3_600_000_000;
            const off = offH === 0 ? '' : ` · ${offH > 0 ? '+' : '−'}${Number.isInteger(offH) ? Math.abs(offH) : Math.abs(offH).toFixed(1)} h`;
            const row = hbox(8);
            const col = vbox(0, {x_expand: true});
            col.add_child(lbl(w.name, 'dp-small', {}, true));
            col.add_child(lbl(`${day}${off}`, 'dp-tiny dp-dim'));
            row.add_child(col);
            row.add_child(lbl(this.fmtTime(t.get_hour(), t.get_minute()), 'dp-mid', {y_align: Clutter.ActorAlign.CENTER}));
            this._detailWorld.add_child(row);
        }
    }

    // ------------------------------------------------------------ text

    private fmtTime(h: number, m: number): string {
        if (this.hour12) return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`;
        return `${pad2(h)}:${pad2(m)}`;
    }

    /** Hours and minutes big; seconds and AM/PM smaller and dimmer on the same baseline. */
    private timeMarkup(h: number, m: number, s?: number): string {
        let out = `${this.hour12 ? String(h % 12 === 0 ? 12 : h % 12) : pad2(h)}:${pad2(m)}`;
        if (s !== undefined) out += `<span size="${SECONDS_SCALE * 100}%" fgalpha="60%">:${pad2(s)}</span>`;
        if (this.hour12) out += `<span size="${AMPM_SCALE * 100}%" fgalpha="70%"> ${h < 12 ? 'AM' : 'PM'}</span>`;
        return out;
    }

    private weekText(now: GLib.DateTime): string {
        return this.optBool('week-number', true) ? ` · ${this.ctx._('W%d').replace('%d', String(now.get_week_of_year()))}` : '';
    }

    private updateDateTexts(now: GLib.DateTime): void {
        const tag = localeTag();
        const d = new Date(now.get_year(), now.get_month() - 1, now.get_day_of_month());
        if (this._dayLabel) {
            // Side layout: the weekday on its own line, then the date.
            this._dayLabel.text = new Intl.DateTimeFormat(tag, {weekday: 'long'}).format(d);
            const leftWidth = this.record.w - PAD_X - this._plan.cellW * 7 - this._plan.gap;
            const month = leftWidth >= 130 ? 'long' : 'short';
            if (this._dateLabel) this._dateLabel.text = new Intl.DateTimeFormat(tag, {day: 'numeric', month}).format(d) + this.weekText(now);
        } else if (this._dateLabel) {
            const weekday = this.record.w >= 280 ? 'long' : 'short';
            this._dateLabel.text = new Intl.DateTimeFormat(tag, {weekday, day: 'numeric', month: 'short'}).format(d) + this.weekText(now);
        }
        if (this._tzChip) {
            const abbr = now.get_timezone_abbreviation() ?? '';
            const offH = Number(now.get_utc_offset()) / 3_600_000_000;
            const sign = offH >= 0 ? '+' : '';
            const off = Number.isInteger(offH) ? `${sign}${offH}` : `${sign}${offH.toFixed(1)}`;
            this._tzChip.text = abbr ? `${abbr} · UTC${off}` : `UTC${off}`;
        }
    }

    private tick(force = false): void {
        const now = GLib.DateTime.new_now_local();
        this._timeLabel?.clutter_text.set_markup(this.timeMarkup(now.get_hour(), now.get_minute(), this.showSeconds ? now.get_second() : undefined));
        const daySig = `${now.get_year()}-${now.get_day_of_year()}-${now.get_utc_offset()}`;
        if (force || daySig !== this._daySig) {
            this._daySig = daySig;
            this.updateDateTexts(now);
        }
        this.renderMiniCalendar(now);
        this.renderMiniWorld(now, force);
        this._face?.queue_repaint();
        if (this.expanded) {
            this.renderWorld(force);
            this.renderMonth();
        }
    }

    // ------------------------------------------------------------ analog face

    private drawFace(cr: Ctx, w: number, h: number): void {
        const cx = w / 2;
        const cy = h / 2;
        const r = Math.min(w, h) / 2 - 1.5;
        const now = GLib.DateTime.new_now_local();
        const sec = now.get_second() + now.get_microsecond() / 1e6;
        const min = now.get_minute() + sec / 60;
        const hour = (now.get_hour() % 12) + min / 60;
        const p = this.palette;

        // dial: a faint disc with a thin rim
        setColor(cr, p.text, 0.07);
        cr.arc(cx, cy, r, 0, Math.PI * 2);
        cr.fill();
        setColor(cr, p.track);
        cr.setLineWidth(Math.max(1, r * 0.025));
        cr.arc(cx, cy, r, 0, Math.PI * 2);
        cr.stroke();

        // minute ticks on larger faces, hour ticks always, the quarters stronger
        const outer = r * 0.9;
        for (let i = 0; i < 60; i++) {
            const hourTick = i % 5 === 0;
            if (!hourTick && r < 36) continue;
            const quarter = i % 15 === 0;
            const len = quarter ? r * 0.15 : hourTick ? r * 0.1 : r * 0.04;
            const a = (i / 60) * Math.PI * 2;
            setColor(cr, hourTick ? p.textDim : p.textFaint);
            cr.setLineWidth(quarter ? Math.max(1.6, r * 0.045) : hourTick ? Math.max(1.1, r * 0.025) : Math.max(0.7, r * 0.012));
            cr.setLineCap(1); // ROUND
            cr.moveTo(cx + Math.sin(a) * (outer - len), cy - Math.cos(a) * (outer - len));
            cr.lineTo(cx + Math.sin(a) * outer, cy - Math.cos(a) * outer);
            cr.stroke();
        }

        const hand = (frac: number, len: number, tail: number, width: number, c: Color) => {
            const a = frac * Math.PI * 2;
            setColor(cr, c);
            cr.setLineWidth(width);
            cr.setLineCap(1);
            cr.moveTo(cx - Math.sin(a) * tail, cy + Math.cos(a) * tail);
            cr.lineTo(cx + Math.sin(a) * len, cy - Math.cos(a) * len);
            cr.stroke();
        };
        hand(hour / 12, r * 0.5, r * 0.08, Math.max(2.6, r * 0.075), p.text);
        hand(min / 60, r * 0.76, r * 0.1, Math.max(1.8, r * 0.05), p.text);
        if (this.optBool('second-hand', true)) {
            const smooth = this.optBool('smooth-seconds', false);
            hand((smooth ? sec : Math.floor(sec)) / 60, r * 0.84, r * 0.2, Math.max(1, r * 0.022), p.accentVivid);
        }
        setColor(cr, p.accentVivid);
        cr.arc(cx, cy, Math.max(2.6, r * 0.065), 0, Math.PI * 2);
        cr.fill();
    }

    onSnapshot(_d: Json): void {
        // no daemon data
    }

    override onOptionsChanged(): void {
        this._worldBuilt = false;
        this.armSeconds();
        this.tick(true);
        super.onOptionsChanged();
    }

    protected override onExpandedChanged(): void {
        // The expanded view has its own calendar and world clock list: keep only the clock on top.
        if (this._calCol) this._calCol.visible = !this.expanded;
        if (this.expanded) {
            const now = GLib.DateTime.new_now_local();
            this._viewYear = now.get_year();
            this._viewMonth = now.get_month();
            this.renderMonth(true);
            this.renderWorld(true);
        }
        this.renderMiniWorld(GLib.DateTime.new_now_local(), true);
    }

    protected override refreshAll(): void {
        this.repaintAll();
        const now = GLib.DateTime.new_now_local();
        this.renderMiniCalendar(now, true);
        if (this.expanded) this.renderMonth(true);
    }
}
