/**
 * D-Bus client for the Deskpulse daemon.
 *
 * Survives daemon restarts: watches the bus name, subscribes again when the owner returns and
 * tells listeners to fetch their history again. Every call is asynchronous; nothing here
 * blocks the shell.
 */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {BUS_NAME, INTERFACE_NAME, OBJECT_PATH} from './constants.js';

export interface AudioSpec {
    source: string;
    bands: number;
    fmin: number;
    fmax: number;
    stereo: boolean;
    fps: number;
    /** 0 = automatic sensitivity */
    gain: number;
    /** 'spectrum' (default FFT bands) or 'waveform' (zero-crossing-stabilized PCM samples). */
    mode?: 'spectrum' | 'waveform';
}

export interface SubSpec {
    topics: string[];
    expanded?: string[];
    intervalMs?: number;
    audio?: AudioSpec | null;
    wantProcs?: boolean;
    wantLatency?: boolean;
    wantGpuDetails?: boolean;
}

export interface Levels {
    bass: number;
    lowMid: number;
    highMid: number;
    treble: number;
    rms: number;
    peak: number;
    beat: number;
    silent: number;
    idle: number;
    /** 0 = spectrum, 1 = waveform */
    mode?: number;
}

export interface SpectrumFrame {
    bands: Uint8Array;
    right: Uint8Array;
    levels: Levels;
}

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

type Listener<T> = (v: T) => void;

class Emitter<T> {
    private _l = new Set<Listener<T>>();
    add(l: Listener<T>): () => void {
        this._l.add(l);
        return () => this._l.delete(l);
    }
    emit(v: T): void {
        for (const l of [...this._l]) {
            try {
                l(v);
            } catch (e) {
                console.error(`Deskpulse listener failed: ${e instanceof Error ? e.stack : e}`);
            }
        }
    }
    clear(): void {
        this._l.clear();
    }
}

function specToDict(spec: SubSpec): Record<string, GLib.Variant> {
    const o: Record<string, GLib.Variant> = {
        topics: GLib.Variant.new_strv(spec.topics),
        expanded: GLib.Variant.new_strv(spec.expanded ?? []),
        interval_ms: GLib.Variant.new_uint32(spec.intervalMs ?? 1000),
    };
    if (spec.wantProcs) o['want_procs'] = GLib.Variant.new_boolean(true);
    if (spec.wantLatency) o['want_latency'] = GLib.Variant.new_boolean(true);
    if (spec.wantGpuDetails) o['want_gpu_details'] = GLib.Variant.new_boolean(true);
    if (spec.audio) {
        const a = spec.audio;
        o['audio_source'] = GLib.Variant.new_string(a.source);
        o['audio_bands'] = GLib.Variant.new_uint32(a.bands);
        o['audio_fmin'] = GLib.Variant.new_double(a.fmin);
        o['audio_fmax'] = GLib.Variant.new_double(a.fmax);
        o['audio_stereo'] = GLib.Variant.new_boolean(a.stereo);
        o['audio_fps'] = GLib.Variant.new_uint32(a.fps);
        o['audio_gain'] = GLib.Variant.new_double(a.gain);
        if (a.mode) o['audio_mode'] = GLib.Variant.new_string(a.mode);
    }
    return o;
}

function specToVariant(spec: SubSpec): GLib.Variant {
    return new GLib.Variant('(a{sv})', [specToDict(spec)]);
}

/** One logical subscription (re-established automatically after a daemon restart). */
export class Subscription {
    remoteId: string | null = null;
    /** A Subscribe call is on its way. */
    pending = false;
    private _spec: SubSpec;
    private readonly _client: DaemonClient;
    closed = false;

    constructor(client: DaemonClient, spec: SubSpec) {
        this._client = client;
        this._spec = spec;
    }

    get spec(): SubSpec {
        return this._spec;
    }

    update(spec: SubSpec): void {
        this._spec = spec;
        if (this.remoteId) void this._client._updateRemote(this);
    }

    close(): void {
        this.closed = true;
        this._client._remove(this);
    }
}

export class DaemonClient {
    readonly onSnapshot = new Emitter<Json>();
    readonly onSpectrum = new Emitter<{id: string; frame: SpectrumFrame}>();
    readonly onMedia = new Emitter<Json>();
    readonly onAlert = new Emitter<Json>();
    readonly onCapsChanged = new Emitter<void>();
    readonly onDevicesChanged = new Emitter<void>();
    /** true when the daemon is on the bus, false when it vanished; also fires on re-appearance. */
    readonly onAvailability = new Emitter<boolean>();

    available = false;
    private _conn: Gio.DBusConnection;
    private _watchId = 0;
    private _sigId = 0;
    private _subs = new Set<Subscription>();
    private _retries = new Set<number>();
    private _config: string | null = null;
    private _cancel = new Gio.Cancellable();
    private _destroyed = false;

    constructor() {
        this._conn = Gio.DBus.session;
    }

    start(): void {
        this._sigId = this._conn.signal_subscribe(
            BUS_NAME, INTERFACE_NAME, null, OBJECT_PATH, null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, name, params) => this._onSignal(name, params),
        );
        this._watchId = Gio.bus_watch_name_on_connection(
            this._conn, BUS_NAME, Gio.BusNameWatcherFlags.AUTO_START,
            () => {
                this.available = true;
                void this._resubscribeAll().then(() => this.onAvailability.emit(true));
            },
            () => {
                this.available = false;
                for (const s of this._subs) s.remoteId = null;
                this.onAvailability.emit(false);
            },
        );
    }

    destroy(): void {
        this._destroyed = true;
        this._cancel.cancel();
        for (const id of this._retries) GLib.source_remove(id);
        this._retries.clear();
        for (const s of this._subs) {
            if (s.remoteId) this._callNoReply('Unsubscribe', new GLib.Variant('(s)', [s.remoteId]));
        }
        this._subs.clear();
        if (this._sigId) this._conn.signal_unsubscribe(this._sigId);
        if (this._watchId) Gio.bus_unwatch_name(this._watchId);
        this._sigId = 0;
        this._watchId = 0;
        for (const e of [this.onSnapshot, this.onSpectrum, this.onMedia, this.onAlert, this.onCapsChanged, this.onDevicesChanged, this.onAvailability]) {
            (e as Emitter<unknown>).clear();
        }
    }

    // ---------------------------------------------------------------- calls

    private _call(method: string, params: GLib.Variant | null, replyType: string | null, timeoutMs = 8000): Promise<GLib.Variant> {
        return new Promise((resolve, reject) => {
            this._conn.call(
                BUS_NAME, OBJECT_PATH, INTERFACE_NAME, method, params,
                replyType ? new GLib.VariantType(replyType) : null,
                Gio.DBusCallFlags.NONE, timeoutMs, this._cancel,
                (_c, res) => {
                    try {
                        resolve(this._conn.call_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                },
            );
        });
    }

    private _callNoReply(method: string, params: GLib.Variant): void {
        this._conn.call(BUS_NAME, OBJECT_PATH, INTERFACE_NAME, method, params, null, Gio.DBusCallFlags.NO_AUTO_START, -1, null, null);
    }

    async getStaticInfo(): Promise<Json> {
        const r = await this._call('GetStaticInfo', null, '(a{sv})');
        const d = r.get_child_value(0).recursiveUnpack() as Record<string, string>;
        const out: Json = {};
        for (const [k, v] of Object.entries(d)) {
            try {
                out[k] = JSON.parse(v);
            } catch {
                out[k] = v;
            }
        }
        return out;
    }

    async getCapabilities(): Promise<Record<string, Json>> {
        const r = await this._call('GetCapabilities', null, '(a{sv})');
        const d = r.get_child_value(0).recursiveUnpack() as Record<string, string>;
        const out: Record<string, Json> = {};
        for (const [k, v] of Object.entries(d)) {
            try {
                out[k] = JSON.parse(v);
            } catch {
                // skip malformed entries
            }
        }
        return out;
    }

    async getHistory(metric: string, seconds: number): Promise<Array<[number, number]>> {
        const r = await this._call('GetHistory', new GLib.Variant('(su)', [metric, seconds]), '(a(xd))');
        return r.get_child_value(0).deepUnpack() as Array<[number, number]>;
    }

    async listAudioDevices(): Promise<Json[]> {
        const r = await this._call('ListAudioDevices', null, '(aa{sv})');
        return r.get_child_value(0).recursiveUnpack() as Json[];
    }

    async getMedia(): Promise<Json> {
        const r = await this._call('GetMedia', null, '(s)');
        try {
            return JSON.parse(r.get_child_value(0).get_string()[0]) as Json;
        } catch {
            return {present: false};
        }
    }

    async getUsage(): Promise<Json> {
        const r = await this._call('GetUsage', null, '(s)');
        try {
            return JSON.parse(r.get_child_value(0).get_string()[0]) as Json;
        } catch {
            return {available: false};
        }
    }

    async resetUsage(): Promise<void> {
        await this._call('ResetUsage', new GLib.Variant('(s)', ['usage']), '()');
    }

    async mediaControl(player: string, action: string): Promise<void> {
        await this._call('MediaControl', new GLib.Variant('(ss)', [player, action]), '()');
    }

    async refresh(what: string): Promise<void> {
        await this._call('Refresh', new GLib.Variant('(s)', [what]), '()');
    }

    async runPrivilegedSetup(action: string): Promise<Json> {
        // pkexec waits for the user to enter their password: allow 2 minutes instead of the default 8 s.
        const r = await this._call('RunPrivilegedSetup', new GLib.Variant('(s)', [action]), '(s)', 120_000);
        try {
            return JSON.parse(r.get_child_value(0).get_string()[0]) as Json;
        } catch {
            return {ok: false, message: 'Unexpected reply'};
        }
    }

    /** Push settings to the daemon (and again after every daemon restart). */
    setConfig(config: Json): void {
        this._config = JSON.stringify(config);
        if (this.available) this._callNoReply('SetConfig', new GLib.Variant('(s)', [this._config]));
    }

    // ------------------------------------------------------- subscriptions

    subscribe(spec: SubSpec): Subscription {
        const s = new Subscription(this, spec);
        this._subs.add(s);
        if (this.available) void this._subscribeRemote(s);
        return s;
    }

    private async _subscribeRemote(s: Subscription): Promise<void> {
        if (s.pending || s.remoteId) return;
        s.pending = true;
        const asked = s.spec;
        try {
            const r = await this._call('Subscribe', specToVariant(asked), '(s)');
            const id = r.get_child_value(0).get_string()[0];
            if (s.closed || this._destroyed) {
                this._callNoReply('Unsubscribe', new GLib.Variant('(s)', [id]));
                return;
            }
            s.remoteId = id;
            // The options may have changed while the call was on its way (a widget learns its size only
            // once it is on screen): without this the daemon would keep the old ones.
            if (s.spec !== asked) void this._updateRemote(s);
        } catch (e) {
            if (!this._destroyed) {
                console.warn(`Deskpulse: subscribe failed: ${e instanceof Error ? e.message : e}`);
                this._retrySubscribe(s);
            }
        } finally {
            s.pending = false;
        }
    }

    /** A failed Subscribe (daemon busy or just restarting) is tried again: the widget would stay dead otherwise. */
    private _retrySubscribe(s: Subscription): void {
        if (s.closed) return;
        const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            this._retries.delete(id);
            if (!this._destroyed && !s.closed && !s.remoteId && this.available && this._subs.has(s)) void this._subscribeRemote(s);
            return GLib.SOURCE_REMOVE;
        });
        this._retries.add(id);
    }

    async _updateRemote(s: Subscription): Promise<void> {
        if (!s.remoteId) return;
        try {
            await this._call('UpdateSubscription', new GLib.Variant('(sa{sv})', [s.remoteId, specToDict(s.spec)]), '()');
        } catch (e) {
            if (!this._destroyed) console.warn(`Deskpulse: update failed: ${e instanceof Error ? e.message : e}`);
        }
    }

    _remove(s: Subscription): void {
        this._subs.delete(s);
        if (s.remoteId && !this._destroyed) this._callNoReply('Unsubscribe', new GLib.Variant('(s)', [s.remoteId]));
        s.remoteId = null;
    }

    private async _resubscribeAll(): Promise<void> {
        if (this._config) this._callNoReply('SetConfig', new GLib.Variant('(s)', [this._config]));
        await Promise.all([...this._subs].map(s => this._subscribeRemote(s)));
    }

    // -------------------------------------------------------------- signals

    private _onSignal(name: string, params: GLib.Variant): void {
        switch (name) {
        case 'Snapshot': {
            const d = params.get_child_value(0).recursiveUnpack() as Record<string, unknown>;
            const out: Json = {};
            for (const [k, v] of Object.entries(d)) {
                if (typeof v === 'string' && (k !== 'on_battery')) {
                    try {
                        out[k] = JSON.parse(v);
                    } catch {
                        out[k] = v;
                    }
                } else {
                    out[k] = k === 'on_battery' ? v === 'true' : v;
                }
            }
            this.onSnapshot.emit(out);
            break;
        }
        case 'Spectrum': {
            const id = params.get_child_value(0).get_string()[0];
            const bands = params.get_child_value(1).deepUnpack() as Uint8Array;
            const right = params.get_child_value(2).deepUnpack() as Uint8Array;
            const levels = params.get_child_value(3).recursiveUnpack() as unknown as Levels;
            this.onSpectrum.emit({id, frame: {bands: new Uint8Array(bands), right: new Uint8Array(right), levels}});
            break;
        }
        case 'MediaChanged': {
            const d = params.get_child_value(0).recursiveUnpack() as Record<string, string>;
            try {
                this.onMedia.emit(JSON.parse(d['state'] ?? '{}') as Json);
            } catch {
                // ignore malformed state
            }
            break;
        }
        case 'Alert':
            this.onAlert.emit(params.get_child_value(0).recursiveUnpack() as Json);
            break;
        case 'CapabilitiesChanged':
            this.onCapsChanged.emit();
            break;
        case 'AudioDevicesChanged':
            this.onDevicesChanged.emit();
            break;
        default:
            break;
        }
    }
}
