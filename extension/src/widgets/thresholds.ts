/** Warning and critical levels, shared with the alert rules so colours and notifications agree. */
import type {Prefs} from '../settings.js';

export interface Limits {
    warn: number;
    crit: number;
}

type RuleMap = Record<string, {enabled?: boolean; threshold?: number} | undefined>;

function rules(prefs: Prefs): RuleMap {
    const raw = prefs.str('alert-rules-json');
    if (!raw) return {};
    try {
        return JSON.parse(raw) as RuleMap;
    } catch {
        return {};
    }
}

const FIXED: Record<string, Limits> = {
    ram_pct: {warn: 80, crit: 92},
    swap_pct: {warn: 50, crit: 80},
    cpu_high: {warn: 80, crit: 95},
    vram_pct: {warn: 80, crit: 95},
};

/**
 * `sensorLimit` is the sensor's own max/crit value in °C when known. Temperature alerts default to
 * that value minus 10 °C (90 °C when the sensor reports none); the warning colour starts 10 °C lower.
 */
export function limitsFor(prefs: Prefs, metric: string, sensorLimit?: number | null, opts?: Record<string, unknown>): Limits {
    const l = baseLimits(prefs, metric, sensorLimit);
    const w = opts?.[`warn-${metric}`];
    const c = opts?.[`crit-${metric}`];
    const crit = typeof c === 'number' && c > 0 ? c : l.crit;
    const warn = typeof w === 'number' && w > 0 ? w : typeof c === 'number' && c > 0 ? Math.min(l.warn, crit - 5) : l.warn;
    return {warn: Math.min(warn, crit), crit};
}

function baseLimits(prefs: Prefs, metric: string, sensorLimit?: number | null): Limits {
    const rule = rules(prefs)[metric];
    if (metric === 'cpu_temp' || metric === 'gpu_temp') {
        const derived = sensorLimit && sensorLimit > 40 ? sensorLimit - 10 : 90;
        const crit = rule?.threshold && rule.threshold > 0 ? rule.threshold : derived;
        return {warn: crit - 10, crit};
    }
    const d = FIXED[metric] ?? {warn: 80, crit: 95};
    const crit = rule?.threshold && rule.threshold > 0 ? rule.threshold : d.crit;
    return {warn: Math.min(d.warn, crit - 5), crit};
}
