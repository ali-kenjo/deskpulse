/**
 * Unit tests for pure TypeScript extension modules (run via `node --test extension/tests/unit.mjs`
 * against the compiled JS in `extension/build/`). Zero GI runtime dependencies.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    computeSurfaceParams,
    hexToColor,
    luminance,
    mix,
    rgba,
    rotateHue,
} from '../build/theme/tokens.js';
import {boxBlurRgb, luma} from '../build/theme/blurMath.js';
import {Series} from '../build/series.js';
import {
    isVerticalOrientation,
    normalizeAngle,
    rotatedBox,
    shouldSwapAspect,
} from '../build/viz/rotation.js';
import {BeatLimiter, ColorSource, medianCut, smooth} from '../build/viz/common.js';
import {shortCpuModel} from '../build/widgets/cpuModel.js';
import {limitsFor} from '../build/widgets/thresholds.js';

// ------------------------------------------------------------------ tokens & transparency

test('computeSurfaceParams: Clear / Floating preset produces true zero-opacity borderless glass', () => {
    const p = computeSurfaceParams(true, true, 0, 0, false);
    assert.equal(p.tintAlpha, 0);
    assert.equal(p.blurAlpha, 0);
    assert.equal(p.useBlur, false);
    assert.equal(p.borderAlpha, 0);
    assert.equal(p.shadowAlpha, 0);
    assert.equal(p.floatingText, true);
});

test('computeSurfaceParams: Airy Glass default has gentle translucent blur & hairline border', () => {
    const p = computeSurfaceParams(true, true, 18, 45, true);
    assert.ok(p.useBlur);
    assert.ok(p.tintAlpha > 0.17 && p.tintAlpha < 0.19);
    assert.ok(p.blurAlpha > 0.4 && p.blurAlpha < 0.7);
    assert.ok(p.borderAlpha > 0 && p.borderAlpha < 0.2);
    assert.equal(p.floatingText, false);
});

test('computeSurfaceParams: Native mode respects opacity and skips blur', () => {
    const p = computeSurfaceParams(false, true, 50, 80, true);
    assert.equal(p.useBlur, false);
    assert.equal(p.tintAlpha, 0.5);
    assert.equal(p.blurAlpha, 0.5);
    assert.ok(p.borderAlpha > 0);
    const borderless = computeSurfaceParams(false, false, 15, 80, false);
    assert.equal(borderless.borderAlpha, 0);
    assert.equal(borderless.shadowAlpha, 0);
    assert.equal(borderless.floatingText, true);
});

test('color helpers parse hex, mix, compute luminance and rotate hue', () => {
    assert.deepEqual(hexToColor('#38e'), hexToColor('3388ee'));
    assert.equal(hexToColor('not-a-color'), null);
    const black = hexToColor('#000000');
    const white = hexToColor('#ffffff');
    assert.equal(luminance(black), 0);
    assert.ok(Math.abs(luminance(white) - 1) < 1e-6);
    const mid = mix(black, white, 0.5);
    assert.equal(rgba(mid, 0.5), 'rgba(128,128,128,0.500)');
    const red = hexToColor('#ff0000');
    const green = rotateHue(red, 120);
    assert.ok(green.g > 0.95 && green.r < 0.05 && green.b < 0.05);
    const blueNeg = rotateHue(red, -480);
    assert.ok(blueNeg.b > 0.95 && blueNeg.r < 0.05 && blueNeg.g < 0.05);
});

// ------------------------------------------------------------------ blur math

test('boxBlurRgb preserves uniform buffers and smooths an impulse', () => {
    const w = 9;
    const h = 9;
    const flat = new Uint8Array(w * h * 3).fill(120);
    const blurredFlat = boxBlurRgb(flat, w, h, 2);
    assert.deepEqual(blurredFlat, flat);

    const impulse = new Uint8Array(w * h * 3);
    const center = (4 * w + 4) * 3;
    impulse[center] = 255;
    impulse[center + 1] = 255;
    impulse[center + 2] = 255;
    const out = boxBlurRgb(impulse, w, h, 2, 2);
    assert.ok(out[center] < 255 && out[center] > 0, 'center pixel should attenuate');
    const neighbor = (4 * w + 5) * 3;
    assert.ok(out[neighbor] > 0, 'neighbor should receive diffused energy');
    assert.ok(out[center] >= out[neighbor], 'center remains brightest');

    const identity = boxBlurRgb(impulse, w, h, 0);
    assert.deepEqual(identity, impulse);
    assert.ok(Math.abs(luma(255, 255, 255) - 1) < 1e-6);
    assert.equal(luma(0, 0, 0), 0);
});

// ------------------------------------------------------------------ time series

test('Series handles warm-up zoom, interpolation, overwrite and trimming', () => {
    const s = new Series(60);
    const t0 = 1_000_000;
    // Push 10 live samples (1 s apart): shorter than 60 s window -> warm-up compresses to 15 s
    for (let i = 0; i < 10; i++) s.push(t0 + i * 1000, i * 10);
    assert.equal(s.length, 10);
    assert.equal(s.last(), 90);
    // Out-of-order / duplicate timestamp overwrites latest sample
    s.push(t0 + 9000, 95);
    assert.equal(s.length, 10);
    assert.equal(s.last(), 95);
    // NaN is ignored
    s.push(t0 + 10000, Number.NaN);
    assert.equal(s.length, 10);

    const res = s.resample(60, 30, t0 + 9000);
    const nonNull = res.filter(v => v !== null).length;
    assert.ok(nonNull >= 18, `expected warm-up zoom + interpolation to fill >=18/30 buckets, got ${nonNull}`);
    assert.equal(s.max(60, t0 + 9000), 95);

    // Samples older than maxSeconds (60 s) are trimmed
    s.push(t0 + 70_000, 42);
    assert.ok(s.length < 11);
});

// ------------------------------------------------------------------ visualizer rotation

test('rotation helpers normalize angles and swap dimensions cleanly at 90/270', () => {
    assert.equal(normalizeAngle(0), 0);
    assert.equal(normalizeAngle(-90), 270);
    assert.equal(normalizeAngle(450), 90);
    assert.equal(normalizeAngle(Number.NaN), 0);

    assert.equal(isVerticalOrientation(0), false);
    assert.equal(isVerticalOrientation(90), true);
    assert.equal(isVerticalOrientation(180), false);
    assert.equal(isVerticalOrientation(270), true);

    assert.equal(shouldSwapAspect(0, 90), true);
    assert.equal(shouldSwapAspect(0, 180), false);
    assert.equal(shouldSwapAspect(90, 270), false);
    assert.equal(shouldSwapAspect(270, 0), true);

    const r0 = rotatedBox(320, 140, 0);
    assert.deepEqual({w: r0.drawW, h: r0.drawH, scale: r0.scale, swapped: r0.swapped}, {w: 320, h: 140, scale: 1, swapped: false});

    const r90 = rotatedBox(140, 320, 90);
    assert.deepEqual({w: r90.drawW, h: r90.drawH, scale: r90.scale, swapped: r90.swapped}, {w: 320, h: 140, scale: 1, swapped: true});

    const r45 = rotatedBox(300, 200, 45);
    assert.ok(r45.scale > 0 && r45.scale < 1, 'non-cardinal angle scales down to fit without clipping');
    const c = Math.abs(Math.cos(r45.rad));
    const s = Math.abs(Math.sin(r45.rad));
    assert.ok((r45.drawW * c + r45.drawH * s) * r45.scale <= 300.01);
    assert.ok((r45.drawW * s + r45.drawH * c) * r45.scale <= 200.01);
});

// ------------------------------------------------------------------ visualizer DSP/color helpers

test('BeatLimiter caps flashes to at most 3 per second and smooth converges', () => {
    const bl = new BeatLimiter();
    let peaks = 0;
    let prev = 0;
    for (let i = 0; i < 20; i++) {
        // Trigger strong beats every 50 ms inside a 1-second window
        const v = bl.update(10 + i * 0.05, 0.05, 0.9);
        if (v > prev + 0.3) peaks++;
        prev = v;
    }
    assert.ok(peaks <= 3, `expected <=3 beat accents/s, got ${peaks}`);

    const risen = smooth(0, 1, 0.05, 0.05, 0.2, 1);
    const fallen = smooth(1, 0, 0.05, 0.05, 0.2, 1);
    assert.ok(risen > 1 - fallen, 'attack is faster than release');
});

test('medianCut extracts distinct colors and ColorSource switches modes cleanly', () => {
    const pixels = new Uint8Array(60 * 3);
    for (let i = 0; i < 20; i++) {
        pixels[i * 3] = 220; pixels[i * 3 + 1] = 40; pixels[i * 3 + 2] = 40;
    }
    for (let i = 20; i < 40; i++) {
        pixels[i * 3] = 40; pixels[i * 3 + 1] = 210; pixels[i * 3 + 2] = 90;
    }
    for (let i = 40; i < 60; i++) {
        pixels[i * 3] = 45; pixels[i * 3 + 1] = 110; pixels[i * 3 + 2] = 230;
    }
    const cols = medianCut(pixels, 3);
    assert.equal(cols.length, 3);

    const cs = new ColorSource();
    cs.palette = {
        dark: true,
        accentVivid: {r: 0.2, g: 0.5, b: 0.9, a: 1},
    };
    cs.mode = 'album';
    // Before album art is set, falls back to accent cleanly without throwing
    const fallback = cs.at(0.5);
    assert.ok(fallback.b > 0.5);
    cs.setAlbum(cols);
    cs.advance(1.0);
    const art = cs.at(0.5);
    assert.ok(Number.isFinite(art.r) && Number.isFinite(art.g) && Number.isFinite(art.b));
});

// ------------------------------------------------------------------ thresholds

test('limitsFor respects sensor limits, global alert rules, and per-widget overrides', () => {
    const fakePrefs = json => ({
        str: key => (key === 'alert-rules-json' ? json : ''),
    });

    assert.deepEqual(limitsFor(fakePrefs(''), 'cpu_temp', 100), {warn: 80, crit: 90});
    assert.deepEqual(limitsFor(fakePrefs(''), 'cpu_temp', null), {warn: 80, crit: 90});
    assert.deepEqual(limitsFor(fakePrefs(''), 'ram_pct'), {warn: 80, crit: 92});

    const customGlobal = JSON.stringify({cpu_temp: {enabled: true, threshold: 82}});
    assert.deepEqual(limitsFor(fakePrefs(customGlobal), 'cpu_temp', 100), {warn: 72, crit: 82});

    assert.deepEqual(
        limitsFor(fakePrefs(''), 'ram_pct', null, {'warn-ram_pct': 70, 'crit-ram_pct': 85}),
        {warn: 70, crit: 85},
    );
});

// ------------------------------------------------------------------ CPU model formatting

test('shortCpuModel condenses Intel, AMD and generic processor names cleanly', () => {
    assert.equal(shortCpuModel('Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz'), 'Intel Core i5-10300H');
    assert.equal(shortCpuModel('13th Gen Intel(R) Core(TM) i7-13700K'), '13th Gen Intel Core i7-13700K');
    assert.equal(shortCpuModel('Intel(R) Core(TM) Ultra 7 155H'), 'Intel Core Ultra 7 155H');
    assert.equal(shortCpuModel('AMD Ryzen 7 5800X 8-Core Processor'), 'AMD Ryzen 7 5800X');
    assert.equal(shortCpuModel('AMD Ryzen 7 7840U w/ Radeon 780M Graphics'), 'AMD Ryzen 7 7840U');
    assert.equal(shortCpuModel('Apple M2 Pro'), 'Apple M2 Pro');
    assert.equal(shortCpuModel('   '), '');
    assert.equal(shortCpuModel(null), '');
});
