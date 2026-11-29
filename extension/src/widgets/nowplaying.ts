/** Now-playing panel: cover, title, artist, album, progress and transport controls. */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import type {Json} from '../daemonClient.js';
import {bar} from '../draw.js';
import type {Palette} from '../theme/theme.js';
import type {WidgetContext} from './context.js';
import {hbox, iconButton, lbl, vbox} from './kit.js';

export function fmtClock(us: number | null | undefined): string {
    if (us === null || us === undefined || us < 0) return '–:––';
    const s = Math.floor(us / 1e6);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Transport controls: previous, play/pause (accent), next; each at least 44 px. */
export function mediaControls(ctx: WidgetContext, getState: () => Json): {box: St.BoxLayout; update: (s: Json) => void} {
    const box = hbox(8, {x_expand: false});
    const act = (a: string) => void ctx.client.mediaControl(String(getState()['player'] ?? ''), a).catch(() => undefined);
    const prev = iconButton('media-skip-backward-symbolic', () => act('previous'));
    const play = iconButton('media-playback-start-symbolic', () => act('play_pause'));
    play.style = 'background-color: #3584e4; color: white;';
    const next = iconButton('media-skip-forward-symbolic', () => act('next'));
    box.add_child(prev);
    box.add_child(play);
    box.add_child(next);
    const update = (s: Json) => {
        const playing = s['status'] === 'Playing';
        (play.child as St.Icon).icon_name = playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        prev.reactive = !!s['can_prev'];
        next.reactive = !!s['can_next'];
        play.reactive = !!s['present'];
        prev.opacity = s['can_prev'] ? 255 : 90;
        next.opacity = s['can_next'] ? 255 : 90;
        play.opacity = s['present'] ? 255 : 90;
    };
    return {box, update};
}

export class NowPlaying {
    readonly box: St.BoxLayout;
    private _ctx: WidgetContext;
    private _palette: () => Palette;
    private _state: Json = {present: false};
    private _stamp = Date.now();
    private _cover: St.Widget;
    private _title: St.Label;
    private _artist: St.Label;
    private _album: St.Label;
    private _progress: St.DrawingArea;
    private _posLabel: St.Label;
    private _lenLabel: St.Label;
    private _controls: ReturnType<typeof mediaControls>;
    private _timer = 0;

    constructor(ctx: WidgetContext, palette: () => Palette) {
        this._ctx = ctx;
        this._palette = palette;
        this.box = vbox(8, {style: 'margin-top: 8px;'});
        const top = hbox(12);
        this._cover = new St.Widget({width: 72, height: 72, style: 'border-radius: 14px; background-color: rgba(128,128,128,0.25);'});
        top.add_child(this._cover);
        const col = vbox(1, {y_align: Clutter.ActorAlign.CENTER});
        this._title = lbl(ctx._('Nothing playing'), 'dp-mid');
        this._artist = lbl('', 'dp-small dp-dim');
        this._album = lbl('', 'dp-tiny dp-dim');
        col.add_child(this._title);
        col.add_child(this._artist);
        col.add_child(this._album);
        top.add_child(col);
        this.box.add_child(top);
        this._progress = new St.DrawingArea({x_expand: true, height: 6});
        this._progress.connect('repaint', a => {
            const cr = a.get_context() as unknown as import('../draw.js').Ctx;
            const [w, h] = a.get_surface_size();
            const p = this._palette();
            const len = (this._state['length_us'] as number | null) ?? 0;
            bar(cr, 0, 0, w, h, len > 0 ? this.position() / len : 0, p.accentVivid, p.track);
            (cr as unknown as {$dispose(): void}).$dispose();
        });
        this.box.add_child(this._progress);
        const times = hbox(4);
        this._posLabel = lbl('–:––', 'dp-tiny dp-dim dp-num', {x_expand: true});
        this._lenLabel = lbl('–:––', 'dp-tiny dp-dim dp-num');
        times.add_child(this._posLabel);
        times.add_child(this._lenLabel);
        this.box.add_child(times);
        this._controls = mediaControls(ctx, () => this._state);
        this._controls.box.x_align = Clutter.ActorAlign.CENTER;
        this._controls.box.x_expand = true;
        this.box.add_child(this._controls.box);
    }

    private position(): number {
        const p = (this._state['position_us'] as number | null) ?? 0;
        if (this._state['status'] === 'Playing') return Math.min(p + (Date.now() - this._stamp) * 1000, (this._state['length_us'] as number | null) ?? Number.MAX_SAFE_INTEGER);
        return p;
    }

    update(s: Json): void {
        this._state = s;
        this._stamp = Date.now();
        const present = !!s['present'];
        this._title.text = present ? String(s['title'] || s['identity'] || this._ctx._('Unknown title')) : this._ctx._('Nothing playing');
        this._artist.text = present ? String(s['artist'] ?? '') : '';
        this._album.text = present ? String(s['album'] ?? '') : '';
        const art = s['art_path'] as string | null | undefined;
        if (art) {
            const uri = Gio.File.new_for_path(art).get_uri().replace(/"/g, '%22');
            this._cover.set_style(`border-radius: 14px; background-image: url("${uri}"); background-size: cover;`);
        } else {
            this._cover.set_style('border-radius: 14px; background-color: rgba(128,128,128,0.25);');
        }
        this._controls.update(s);
        this.tick();
    }

    private tick(): void {
        const len = (this._state['length_us'] as number | null) ?? null;
        this._posLabel.text = this._state['present'] ? fmtClock(this.position()) : '–:––';
        this._lenLabel.text = this._state['present'] ? fmtClock(len) : '–:––';
        this._progress.queue_repaint();
    }

    /** Tick once a second, only while the panel is visible and something plays. */
    setActive(on: boolean): void {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        if (!on) return;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this.tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    destroy(): void {
        this.setActive(false);
    }
}
