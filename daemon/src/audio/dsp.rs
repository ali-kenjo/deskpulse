//! Audio analysis: Hann-windowed FFT, 64 log-spaced bands (30 Hz – 16 kHz), range energies,
//! automatic sensitivity and spectral-flux beat detection.

use realfft::{RealFftPlanner, RealToComplex};
use std::sync::Arc;

pub const FFT_SIZE: usize = 2048;
pub const BANDS: usize = 64;
pub const WAVEFORM_LEN: usize = 128;
pub const F_MIN: f32 = 30.0;
pub const F_MAX: f32 = 16000.0;
const DB_FLOOR: f32 = -78.0;
/// Overall level below which the signal counts as silence (noise gate), in dBFS.
const GATE_DBFS: f32 = -72.0;

#[derive(Clone, Debug, Default)]
pub struct Levels {
    pub bass: f32,
    pub low_mid: f32,
    pub high_mid: f32,
    pub treble: f32,
    pub rms: f32,
    pub peak: f32,
    pub beat: f32,
}

#[derive(Clone, Debug)]
pub struct Frame {
    /// 0..1 per band before sensitivity gain, mono mix.
    pub bands: [f32; BANDS],
    pub left: Option<[f32; BANDS]>,
    pub right: Option<[f32; BANDS]>,
    /// Zero-crossing-stabilized time-domain PCM waveform (-1..1), mono mix.
    pub waveform: [f32; WAVEFORM_LEN],
    pub waveform_left: Option<[f32; WAVEFORM_LEN]>,
    pub waveform_right: Option<[f32; WAVEFORM_LEN]>,
    pub levels: Levels,
    /// Gain the automatic sensitivity would apply to spectrum bands.
    pub auto_gain: f32,
    /// Gain the automatic sensitivity would apply to time-domain waveforms.
    pub wave_gain: f32,
    pub silent: bool,
}

pub fn band_edges() -> [f32; BANDS + 1] {
    let mut e = [0.0; BANDS + 1];
    let r = (F_MAX / F_MIN).ln();
    for (i, v) in e.iter_mut().enumerate() {
        *v = F_MIN * (r * i as f32 / BANDS as f32).exp();
    }
    e
}

/// Center frequency of band i.
pub fn band_center(i: usize) -> f32 {
    let e = band_edges();
    (e[i] * e[i + 1]).sqrt()
}

pub struct Analyzer {
    rate: f32,
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
    mono: Vec<f32>,
    left: Vec<f32>,
    right: Vec<f32>,
    scratch_in: Vec<f32>,
    spectrum: Vec<realfft::num_complex::Complex<f32>>,
    mag_buf: Vec<f32>,
    prev_mag: Vec<f32>,
    flux_hist: Vec<f32>,
    beat_env: f32,
    since_beat: f32,
    agc_ref: f32,
    wave_agc_ref: f32,
    edges: [f32; BANDS + 1],
    tilt: [f32; BANDS],
    last_len: usize,
}

impl Analyzer {
    pub fn new(sample_rate: f32) -> Self {
        let sample_rate = if sample_rate.is_finite() && sample_rate >= 4000.0 { sample_rate } else { 48000.0 };
        let mut planner = RealFftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);
        let window: Vec<f32> = (0..FFT_SIZE)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE as f32 - 1.0)).cos())
            .collect();
        let spectrum = fft.make_output_vec();
        let mag_len = spectrum.len();
        let edges = band_edges();
        let mut tilt = [0.0; BANDS];
        for (i, t) in tilt.iter_mut().enumerate() {
            // +3 dB/octave above 200 Hz keeps treble visible next to bass-heavy music.
            *t = 3.0 * (band_center(i) / 200.0).max(1.0).log2();
        }
        Analyzer {
            rate: sample_rate,
            fft,
            window,
            mono: vec![0.0; FFT_SIZE],
            left: vec![0.0; FFT_SIZE],
            right: vec![0.0; FFT_SIZE],
            scratch_in: vec![0.0; FFT_SIZE],
            spectrum,
            mag_buf: vec![0.0; mag_len],
            prev_mag: vec![0.0; FFT_SIZE / 2 + 1],
            flux_hist: Vec::with_capacity(64),
            beat_env: 0.0,
            since_beat: 1.0,
            agc_ref: 0.5,
            wave_agc_ref: 0.25,
            edges,
            tilt,
            last_len: 0,
        }
    }

    pub fn sample_rate(&self) -> f32 {
        self.rate
    }

    /// Push interleaved stereo (or mono when `channels == 1`) float samples.
    pub fn push(&mut self, data: &[f32], channels: usize) {
        let ch = channels.max(1);
        let frames = data.len() / ch;
        let take = frames.min(FFT_SIZE);
        let skip = frames - take;
        // Shift old content left and append the new frames.
        for v in [&mut self.mono, &mut self.left, &mut self.right] {
            v.copy_within(take.., 0);
        }
        let base = FFT_SIZE - take;
        for i in 0..take {
            let f = skip + i;
            let l = data[f * ch];
            let r = if ch > 1 { data[f * ch + 1] } else { l };
            self.left[base + i] = l;
            self.right[base + i] = r;
            self.mono[base + i] = 0.5 * (l + r);
        }
        self.last_len = take;
    }

    #[allow(clippy::needless_range_loop)] // windowing two parallel buffers
    fn compute_magnitudes(&mut self, which: u8) {
        let src = match which {
            0 => &self.mono,
            1 => &self.left,
            _ => &self.right,
        };
        for i in 0..FFT_SIZE {
            self.scratch_in[i] = src[i] * self.window[i];
        }
        let _ = self.fft.process(&mut self.scratch_in, &mut self.spectrum);
        // Amplitude normalisation: a full-scale sine → 1.0 (Hann coherent gain 0.5).
        let norm = 2.0 / (FFT_SIZE as f32 * 0.5);
        for (dst, c) in self.mag_buf.iter_mut().zip(self.spectrum.iter()) {
            *dst = c.norm() * norm;
        }
    }

    /// Find a rising zero-crossing in the second-to-last quarter of the PCM buffer so oscilloscope
    /// waveforms stay phase-locked instead of jittering erratically across frames.
    fn waveform_trigger(&self) -> usize {
        const SPAN: usize = 512; // ~10.7 ms at 48 kHz (1–2 bass cycles)
        let search_start = FFT_SIZE - SPAN * 2;
        let search_end = FFT_SIZE - SPAN;
        let mut armed = false;
        let mut best: Option<(usize, f32)> = None;
        for i in search_start..search_end {
            let a = self.mono[i];
            let b = self.mono[i + 1];
            if a < -0.005 {
                armed = true;
            }
            if armed && a <= 0.0 && b > 0.0 {
                let slope = b - a;
                if best.is_none_or(|(_, s)| slope > s) {
                    best = Some((i, slope));
                }
                // Take the first clean rising edge once slope is meaningful for low latency.
                if slope > 0.01 {
                    return i;
                }
            }
        }
        best.map(|(i, _)| i).unwrap_or(search_end)
    }

    /// Downsample 512 time-domain samples starting at `start` into `WAVEFORM_LEN` points.
    fn extract_waveform(src: &[f32], start: usize) -> [f32; WAVEFORM_LEN] {
        const STEP: usize = 4; // 512 / 128
        let mut out = [0.0f32; WAVEFORM_LEN];
        let base = start.min(src.len().saturating_sub(WAVEFORM_LEN * STEP));
        for (i, slot) in out.iter_mut().enumerate() {
            let o = base + i * STEP;
            let avg = (src[o] + src[o + 1] + src[o + 2] + src[o + 3]) * 0.25;
            *slot = if avg.is_finite() { avg.clamp(-1.0, 1.0) } else { 0.0 };
        }
        out
    }

    #[allow(clippy::needless_range_loop)] // the band index addresses edges, tilt and output together
    fn bands_from_mag(&self, mag: &[f32]) -> [f32; BANDS] {
        let bin_hz = self.rate / FFT_SIZE as f32;
        let mut out = [0.0f32; BANDS];
        if !bin_hz.is_finite() || bin_hz <= 0.0 || mag.is_empty() {
            return out;
        }
        let max_bin = mag.len();
        for i in 0..BANDS {
            let (lo, hi) = (self.edges[i], self.edges[i + 1]);
            let a = (lo / bin_hz).floor() as usize;
            if a >= max_bin {
                // Frequency band lies above Nyquist (e.g. 8/16 kHz Bluetooth HFP streams).
                continue;
            }
            let b = ((hi / bin_hz).ceil() as usize).min(max_bin);
            let amp = if b > a + 1 {
                // Energy mean over the bins that fall into the band.
                let n = (b - a) as f32;
                (mag[a..b].iter().map(|m| m * m).sum::<f32>() / n).sqrt()
            } else {
                // Narrow band (below the bin spacing): interpolate at the center frequency.
                let pos = band_center(i) / bin_hz;
                let k = pos.floor() as usize;
                if k >= max_bin {
                    continue;
                }
                let fr = pos - k as f32;
                let m0 = mag[k];
                let m1 = mag[(k + 1).min(max_bin - 1)];
                m0 * (1.0 - fr) + m1 * fr
            };
            let db = 20.0 * amp.max(1e-9).log10() + self.tilt[i];
            out[i] = ((db - DB_FLOOR) / -DB_FLOOR).clamp(0.0, 1.0);
        }
        out
    }

    fn range_energy(&self, mag: &[f32], f0: f32, f1: f32) -> f32 {
        let bin_hz = self.rate / FFT_SIZE as f32;
        if !bin_hz.is_finite() || bin_hz <= 0.0 || mag.len() <= 1 {
            return 0.0;
        }
        let a = ((f0 / bin_hz) as usize).max(1);
        if a >= mag.len() {
            return 0.0;
        }
        let b = ((f1 / bin_hz).ceil() as usize).min(mag.len()).max(a + 1).min(mag.len());
        let e = mag[a..b].iter().map(|m| m * m).sum::<f32>();
        let amp = e.sqrt();
        let db = 20.0 * amp.max(1e-9).log10();
        ((db - DB_FLOOR) / -DB_FLOOR).clamp(0.0, 1.0)
    }

    /// Analyse the current window. `stereo` also computes per-channel bands.
    #[allow(clippy::needless_range_loop)] // flux accumulates over bins while updating the previous spectrum
    pub fn process(&mut self, stereo: bool, dt: f32) -> Frame {
        // Time-domain levels over the latest hop (or the last 1024 samples).
        let n = self.last_len.clamp(256, FFT_SIZE);
        let tail = &self.mono[FFT_SIZE - n..];
        let mut sum = 0.0f32;
        let mut peak = 0.0f32;
        for s in tail {
            sum += s * s;
            peak = peak.max(s.abs());
        }
        let rms_lin = (sum / n as f32).sqrt();
        let rms_db = 20.0 * rms_lin.max(1e-9).log10();
        let silent = rms_db < GATE_DBFS;

        self.compute_magnitudes(0);
        let mut bands = self.bands_from_mag(&self.mag_buf);
        let mut levels = Levels {
            bass: self.range_energy(&self.mag_buf, 20.0, 150.0),
            low_mid: self.range_energy(&self.mag_buf, 150.0, 600.0),
            high_mid: self.range_energy(&self.mag_buf, 600.0, 4000.0),
            treble: self.range_energy(&self.mag_buf, 4000.0, 16000.0),
            rms: ((rms_db + 60.0) / 60.0).clamp(0.0, 1.0),
            peak: ((20.0 * peak.max(1e-9).log10() + 60.0) / 60.0).clamp(0.0, 1.0),
            beat: 0.0,
        };

        // Beat: spectral flux of log-compressed magnitudes below 4 kHz with an adaptive threshold.
        let hi = (4000.0 / (self.rate / FFT_SIZE as f32)) as usize;
        let mut flux = 0.0f32;
        for k in 1..hi.min(self.mag_buf.len()) {
            let m = (1.0 + 50.0 * self.mag_buf[k]).ln();
            flux += (m - self.prev_mag[k]).max(0.0);
            self.prev_mag[k] = m;
        }
        let (mut left, mut right) = (None, None);
        if stereo {
            self.compute_magnitudes(1);
            left = Some(self.bands_from_mag(&self.mag_buf));
            self.compute_magnitudes(2);
            right = Some(self.bands_from_mag(&self.mag_buf));
        }

        // Time-domain waveform (mono + optional stereo, using the same trigger point for phase alignment).
        let trig = self.waveform_trigger();
        let mut waveform = Self::extract_waveform(&self.mono, trig);
        let (mut waveform_left, mut waveform_right) = if stereo {
            (Some(Self::extract_waveform(&self.left, trig)), Some(Self::extract_waveform(&self.right, trig)))
        } else {
            (None, None)
        };
        let mean = if self.flux_hist.is_empty() { 0.0 } else { self.flux_hist.iter().sum::<f32>() / self.flux_hist.len() as f32 };
        let var = if self.flux_hist.is_empty() { 0.0 } else { self.flux_hist.iter().map(|f| (f - mean).powi(2)).sum::<f32>() / self.flux_hist.len() as f32 };
        let thr = mean + 1.4 * var.sqrt() + 0.05;
        self.since_beat += dt;
        if !silent && flux > thr && self.since_beat > 0.16 && self.flux_hist.len() > 8 {
            let strength = ((flux - thr) / thr.max(0.1)).clamp(0.0, 1.0).max(0.25);
            self.beat_env = self.beat_env.max(strength);
            self.since_beat = 0.0;
        }
        if self.flux_hist.len() >= 48 {
            self.flux_hist.remove(0);
        }
        self.flux_hist.push(flux);
        self.beat_env *= (-dt / 0.12).exp();
        levels.beat = if silent { 0.0 } else { self.beat_env };

        // Automatic sensitivity: follow the loudest band, release slowly.
        let top = bands.iter().cloned().fold(0.0f32, f32::max);
        if top > self.agc_ref {
            self.agc_ref = top;
        } else {
            self.agc_ref = (self.agc_ref - dt / 6.0 * 0.5).max(top).max(0.38);
        }
        let auto_gain = (0.92 / self.agc_ref).clamp(1.0, 2.4);

        // Waveform AGC: follow recent peak amplitude so quiet material stays visible without hard clipping.
        let wpeak = waveform.iter().fold(0.0f32, |a, s| a.max(s.abs()));
        if wpeak > self.wave_agc_ref {
            self.wave_agc_ref = wpeak;
        } else {
            self.wave_agc_ref = (self.wave_agc_ref - dt / 4.0 * 0.35).max(wpeak).max(0.14);
        }
        let wave_gain = (0.82 / self.wave_agc_ref).clamp(0.8, 5.0);

        if silent {
            bands = [0.0; BANDS];
            waveform = [0.0; WAVEFORM_LEN];
            levels = Levels::default();
            left = left.map(|_| [0.0; BANDS]);
            right = right.map(|_| [0.0; BANDS]);
            waveform_left = waveform_left.map(|_| [0.0; WAVEFORM_LEN]);
            waveform_right = waveform_right.map(|_| [0.0; WAVEFORM_LEN]);
        }
        Frame { bands, left, right, waveform, waveform_left, waveform_right, levels, auto_gain, wave_gain, silent }
    }
}

/// Resample a time-domain waveform (-1..1) to `n` quantized bytes centered at 128 (0.0 -> 128).
pub fn quantize_waveform(wave: &[f32; WAVEFORM_LEN], n: usize, gain: f32) -> Vec<u8> {
    if n == 0 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(n);
    let max_idx = (WAVEFORM_LEN - 1) as f32;
    for i in 0..n {
        let pos = if n > 1 { i as f32 / (n - 1) as f32 * max_idx } else { 0.0 };
        let k = (pos.floor() as usize).min(WAVEFORM_LEN - 1);
        let fr = pos - k as f32;
        let s0 = wave[k];
        let s1 = wave[(k + 1).min(WAVEFORM_LEN - 1)];
        let raw = (s0 * (1.0 - fr) + s1 * fr) * gain;
        // Soft-knee saturation keeps loud transients musical instead of flat-topping.
        let shaped = raw.tanh();
        let byte = (128.0 + shaped * 127.0).round().clamp(0.0, 255.0) as u8;
        out.push(byte);
    }
    out
}

/// Resample 64 bands to `n` outputs over [fmin, fmax]; average when shrinking, interpolate when growing.
pub fn resample(bands: &[f32; BANDS], n: usize, fmin: f32, fmax: f32, gain: f32) -> Vec<u8> {
    if n == 0 {
        return Vec::new();
    }
    let r = (F_MAX / F_MIN).ln();
    let pos = |f: f32| ((f.clamp(F_MIN, F_MAX) / F_MIN).ln() / r * BANDS as f32).clamp(0.0, BANDS as f32);
    let (p0, p1) = (pos(fmin), pos(fmax.max(fmin * 1.01)));
    let span = (p1 - p0).max(0.5);
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let a = p0 + span * i as f32 / n as f32;
        let b = p0 + span * (i + 1) as f32 / n as f32;
        let v = if b - a >= 1.0 {
            // average the covered bands (weighted by overlap)
            let (mut s, mut w) = (0.0, 0.0);
            let mut k = a.floor() as usize;
            while (k as f32) < b && k < BANDS {
                let ov = (b.min(k as f32 + 1.0) - a.max(k as f32)).max(0.0);
                s += bands[k] * ov;
                w += ov;
                k += 1;
            }
            if w > 0.0 { s / w } else { 0.0 }
        } else {
            // interpolate at the center, between band centers (index + 0.5)
            let c = (a + b) * 0.5 - 0.5;
            let k = c.floor().max(0.0) as usize;
            let fr = (c - k as f32).clamp(0.0, 1.0);
            let b0 = bands[k.min(BANDS - 1)];
            let b1 = bands[(k + 1).min(BANDS - 1)];
            b0 * (1.0 - fr) + b1 * fr
        };
        out.push((v * gain).clamp(0.0, 1.0) * 255.0);
    }
    out.into_iter().map(|v| v.round() as u8).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f32, rate: f32, n: usize, amp: f32) -> Vec<f32> {
        (0..n)
            .flat_map(|i| {
                let v = amp * (2.0 * std::f32::consts::PI * freq * i as f32 / rate).sin();
                [v, v]
            })
            .collect()
    }

    fn peak_band(f: &Frame) -> usize {
        f.bands.iter().enumerate().max_by(|a, b| a.1.partial_cmp(b.1).unwrap()).unwrap().0
    }

    #[test]
    fn sine_sweep_lands_in_right_bands() {
        let rate = 48000.0;
        let mut last = 0;
        for freq in [60.0, 150.0, 440.0, 1000.0, 3000.0, 8000.0, 14000.0] {
            let mut a = Analyzer::new(rate);
            a.push(&sine(freq, rate, FFT_SIZE, 0.5), 2);
            let f = a.process(false, 0.016);
            let b = peak_band(&f);
            let c = band_center(b);
            assert!((c / freq).log2().abs() < 0.45, "freq {freq} peaked at band {b} ({c} Hz)");
            assert!(b >= last, "bands must rise with frequency");
            last = b;
        }
    }

    #[test]
    fn silence_gives_zeros() {
        let mut a = Analyzer::new(48000.0);
        a.push(&vec![0.0; FFT_SIZE * 2], 2);
        let f = a.process(true, 0.016);
        assert!(f.silent);
        assert!(f.bands.iter().all(|b| *b == 0.0));
        assert_eq!(f.levels.rms, 0.0);
        assert_eq!(f.levels.beat, 0.0);
    }

    #[test]
    fn clipping_is_bounded() {
        let mut a = Analyzer::new(44100.0);
        let sq: Vec<f32> = (0..FFT_SIZE).flat_map(|i| { let v = if (i / 50) % 2 == 0 { 3.0 } else { -3.0 }; [v, v] }).collect();
        a.push(&sq, 2);
        let f = a.process(true, 0.016);
        assert!(f.bands.iter().all(|b| b.is_finite() && *b >= 0.0 && *b <= 1.0));
        assert!(f.levels.peak <= 1.0 && f.levels.rms <= 1.0);
        assert!(f.left.unwrap().iter().all(|b| b.is_finite()));
    }

    #[test]
    fn stereo_separates_channels() {
        let rate = 48000.0;
        let data: Vec<f32> = (0..FFT_SIZE)
            .flat_map(|i| [0.5 * (2.0 * std::f32::consts::PI * 500.0 * i as f32 / rate).sin(), 0.0])
            .collect();
        let mut a = Analyzer::new(rate);
        a.push(&data, 2);
        let f = a.process(true, 0.016);
        let l: f32 = f.left.unwrap().iter().sum();
        let r: f32 = f.right.unwrap().iter().sum();
        assert!(l > r * 3.0, "left {l} right {r}");
    }

    #[test]
    fn range_energy_bass_vs_treble() {
        let rate = 48000.0;
        let mut a = Analyzer::new(rate);
        a.push(&sine(80.0, rate, FFT_SIZE, 0.5), 2);
        let f = a.process(false, 0.016);
        assert!(f.levels.bass > f.levels.treble + 0.3);
    }

    #[test]
    fn beat_fires_on_onset() {
        let rate = 48000.0;
        let mut a = Analyzer::new(rate);
        let mut fired = false;
        for i in 0..90 {
            let amp = if i % 20 == 12 { 0.9 } else { 0.02 };
            a.push(&sine(70.0, rate, 800, amp), 2);
            let f = a.process(false, 0.016);
            if i > 10 && f.levels.beat > 0.2 {
                fired = true;
            }
        }
        assert!(fired);
    }

    #[test]
    fn resample_counts_and_range() {
        let mut b = [0.0f32; BANDS];
        b[10] = 1.0;
        let few = resample(&b, 8, F_MIN, F_MAX, 1.0);
        let many = resample(&b, 120, F_MIN, F_MAX, 1.0);
        assert_eq!(few.len(), 8);
        assert_eq!(many.len(), 120);
        assert!(few.iter().any(|v| *v > 0));
        let narrowed = resample(&b, 16, 500.0, 2000.0, 1.0);
        assert_eq!(narrowed.len(), 16);
        assert_eq!(resample(&b, 0, F_MIN, F_MAX, 1.0).len(), 0);
    }

    #[test]
    fn waveform_extraction_and_quantization() {
        let rate = 48000.0;
        let mut a = Analyzer::new(rate);
        a.push(&sine(220.0, rate, FFT_SIZE, 0.5), 2);
        let f = a.process(true, 0.016);
        let amp = f.waveform.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(amp > 0.3, "expected clear sine waveform amplitude, got {amp}");
        let q = quantize_waveform(&f.waveform, 64, f.wave_gain);
        assert_eq!(q.len(), 64);
        assert!(q.iter().any(|&b| b > 160) && q.iter().any(|&b| b < 96));

        // Silence produces flat centered 128s.
        a.push(&vec![0.0; FFT_SIZE * 2], 2);
        let s = a.process(true, 0.016);
        assert!(s.waveform.iter().all(|&v| v == 0.0));
        assert!(quantize_waveform(&s.waveform, 32, 1.0).iter().all(|&b| b == 128));
    }

    #[test]
    fn waveform_stereo_separates_channels() {
        let rate = 48000.0;
        let data: Vec<f32> = (0..FFT_SIZE)
            .flat_map(|i| [0.6 * (2.0 * std::f32::consts::PI * 300.0 * i as f32 / rate).sin(), 0.0])
            .collect();
        let mut a = Analyzer::new(rate);
        a.push(&data, 2);
        let f = a.process(true, 0.016);
        let lp = f.waveform_left.unwrap().iter().fold(0.0f32, |m, s| m.max(s.abs()));
        let rp = f.waveform_right.unwrap().iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(lp > 0.4 && rp < 1e-4, "lp={lp} rp={rp}");
    }

    #[test]
    fn low_and_zero_sample_rates_do_not_panic() {
        for rate in [0.0f32, 8000.0, 16000.0] {
            let mut a = Analyzer::new(rate);
            a.push(&sine(440.0, a.sample_rate(), FFT_SIZE, 0.5), 2);
            let f = a.process(true, 0.016);
            assert!(f.bands.iter().all(|b| b.is_finite() && *b >= 0.0 && *b <= 1.0));
            if rate == 8000.0 {
                // Bands strictly above Nyquist (4 kHz) must be zero, not repeating the Nyquist bin.
                assert_eq!(f.bands[BANDS - 1], 0.0);
                assert_eq!(f.levels.treble, 0.0);
            }
        }
    }
}
