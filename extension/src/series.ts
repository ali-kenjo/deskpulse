/** Time series for the mini graphs: live samples plus history fetched from the daemon. */

export class Series {
    private _t: number[] = [];
    private _v: number[] = [];
    private readonly _maxMs: number;

    constructor(maxSeconds = 3700) {
        this._maxMs = maxSeconds * 1000;
    }

    push(tMs: number, v: number): void {
        if (!Number.isFinite(v)) return;
        const n = this._t.length;
        if (n > 0 && (this._t[n - 1] ?? 0) >= tMs) {
            this._v[n - 1] = v;
            return;
        }
        this._t.push(tMs);
        this._v.push(v);
        this._trim(tMs);
    }

    /** Replace everything with daemon history (points are [unix ms, value]). */
    setHistory(points: Array<[number, number]>): void {
        this._t = [];
        this._v = [];
        for (const [t, v] of points) {
            this._t.push(t);
            this._v.push(v);
        }
    }

    private _trim(now: number): void {
        const cut = now - this._maxMs;
        let i = 0;
        while (i < this._t.length && (this._t[i] ?? 0) < cut) i++;
        if (i > 0) {
            this._t.splice(0, i);
            this._v.splice(0, i);
        }
    }

    get length(): number {
        return this._t.length;
    }

    last(): number | null {
        return this._v.length ? (this._v[this._v.length - 1] ?? null) : null;
    }

    /**
     * Resample the last `windowSec` seconds ending at `nowMs` into `buckets` averaged buckets.
     * Right after login (when recorded history covers less than `windowSec`), smoothly zooms the
     * x-axis to the available warm-up span (at least 15 s) so fresh sparklines look full rather
     * than a 2 px sliver on the far right, widening organically to `windowSec` as samples arrive.
     */
    resample(windowSec: number, buckets: number, nowMs: number): Array<number | null> {
        const out: Array<number | null> = new Array<number | null>(buckets).fill(null);
        const n = this._t.length;
        if (n === 0 || buckets < 1) return out;
        const sum = new Array<number>(buckets).fill(0);
        const cnt = new Array<number>(buckets).fill(0);
        const fullSpan = windowSec * 1000;
        const firstT = this._t[0] ?? nowMs;
        const lastT = this._t[n - 1] ?? nowMs;
        const recorded = Math.max(0, nowMs - firstT);
        // Only compress during initial warm-up when we have continuous recent samples shorter than fullSpan.
        const span = firstT > nowMs - fullSpan && lastT >= nowMs - 15_000
            ? Math.min(fullSpan, Math.max(5_000, recorded))
            : fullSpan;
        const start = nowMs - span;
        for (let i = n - 1; i >= 0; i--) {
            const t = this._t[i] ?? 0;
            if (t < start) break;
            const b = Math.min(buckets - 1, Math.max(0, Math.floor(((t - start) / span) * buckets)));
            sum[b] = (sum[b] ?? 0) + (this._v[i] ?? 0);
            cnt[b] = (cnt[b] ?? 0) + 1;
        }
        // Fill sparse warm-up buckets between consecutive live points so a 1 s sampler renders a smooth curve.
        let prevIdx = -1;
        for (let b = 0; b < buckets; b++) {
            if ((cnt[b] ?? 0) > 0) {
                const v = (sum[b] ?? 0) / (cnt[b] ?? 1);
                out[b] = v;
                if (prevIdx >= 0 && b - prevIdx > 1 && b - prevIdx <= Math.ceil((buckets * 4000) / span)) {
                    const pv = out[prevIdx] as number;
                    for (let k = prevIdx + 1; k < b; k++) {
                        out[k] = pv + ((v - pv) * (k - prevIdx)) / (b - prevIdx);
                    }
                }
                prevIdx = b;
            }
        }
        return out;
    }

    max(windowSec: number, nowMs: number): number {
        let m = 0;
        const start = nowMs - windowSec * 1000;
        for (let i = this._t.length - 1; i >= 0; i--) {
            if ((this._t[i] ?? 0) < start) break;
            m = Math.max(m, this._v[i] ?? 0);
        }
        return m;
    }
}
