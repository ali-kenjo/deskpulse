//! Audio analysis: Hann-windowed FFT, 64 log-spaced bands (30 Hz – 16 kHz), range energies,
//! automatic sensitivity and spectral-flux beat detection.

use realfft::{RealFftPlanner, RealToComplex};
use std::sync::Arc;

pub const FFT_SIZE: usize = 2048;
pub const BANDS: usize = 64;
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
    pub levels: Levels,
    /// Gain the automatic sensitivity would apply.
    pub auto_gain: f32,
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
    prev_mag: Vec<f32>,
    flux_hist: Vec<f32>,
    beat_env: f32,
    since_beat: f32,
    agc_ref: f32,
    edges: [f32; BANDS + 1],
    tilt: [f32; BANDS],
    last_len: usize,
}

impl Analyzer {
    pub fn new(sample_rate: f32) -> Self {
        let mut planner = RealFftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);
        let window: Vec<f32> = (0..FFT_SIZE)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE as f32 - 1.0)).cos())
            .collect();
        let spectrum = fft.make_output_vec();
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
            prev_mag: vec![0.0; FFT_SIZE / 2 + 1],
            flux_hist: Vec::with_capacity(64),
            beat_env: 0.0,
            since_beat: 1.0,
            agc_ref: 0.5,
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
    fn magnitudes(&mut self, which: u8) -> Vec<f32> {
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
        self.spectrum.iter().map(|c| c.norm() * norm).collect()
    }

    #[allow(clippy::needless_range_loop)] // the band index addresses edges, tilt and output together
    fn bands_from_mag(&self, mag: &[f32]) -> [f32; BANDS] {
        let bin_hz = self.rate / FFT_SIZE as f32;
        let mut out = [0.0f32; BANDS];
        for i in 0..BANDS {
            let (lo, hi) = (self.edges[i], self.edges[i + 1]);
            let a = (lo / bin_hz).floor() as usize;
            let b = ((hi / bin_hz).ceil() as usize).min(mag.len() - 1);
            let amp = if b > a + 1 {
                // Energy mean over the bins that fall into the band.
                let n = (b - a) as f32;
                (mag[a..b].iter().map(|m| m * m).sum::<f32>() / n).sqrt()
            } else {
                // Narrow band (below the bin spacing): interpolate at the center frequency.
                let pos = band_center(i) / bin_hz;
                let k = pos.floor() as usize;
                let fr = pos - k as f32;
                let m0 = mag[k.min(mag.len() - 1)];
                let m1 = mag[(k + 1).min(mag.len() - 1)];
                m0 * (1.0 - fr) + m1 * fr
            };
            let db = 20.0 * amp.max(1e-9).log10() + self.tilt[i];
            out[i] = ((db - DB_FLOOR) / -DB_FLOOR).clamp(0.0, 1.0);
        }
        out
    }

    fn range_energy(&self, mag: &[f32], f0: f32, f1: f32) -> f32 {
        let bin_hz = self.rate / FFT_SIZE as f32;
        let a = ((f0 / bin_hz) as usize).max(1);
        let b = ((f1 / bin_hz).ceil() as usize).min(mag.len() - 1).max(a + 1);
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

        let mag = self.magnitudes(0);
        let mut bands = self.bands_from_mag(&mag);
        let (mut left, mut right) = (None, None);
        if stereo {
            let ml = self.magnitudes(1);
            let mr = self.magnitudes(2);
            left = Some(self.bands_from_mag(&ml));
            right = Some(self.bands_from_mag(&mr));
        }
        let mut levels = Levels {
            bass: self.range_energy(&mag, 20.0, 150.0),
            low_mid: self.range_energy(&mag, 150.0, 600.0),
            high_mid: self.range_energy(&mag, 600.0, 4000.0),
            treble: self.range_energy(&mag, 4000.0, 16000.0),
            rms: ((rms_db + 60.0) / 60.0).clamp(0.0, 1.0),
            peak: ((20.0 * peak.max(1e-9).log10() + 60.0) / 60.0).clamp(0.0, 1.0),
            beat: 0.0,
        };

        // Beat: spectral flux of log-compressed magnitudes below 4 kHz with an adaptive threshold.
        let hi = (4000.0 / (self.rate / FFT_SIZE as f32)) as usize;
        let mut flux = 0.0f32;
        for k in 1..hi.min(mag.len()) {
            let m = (1.0 + 50.0 * mag[k]).ln();
            flux += (m - self.prev_mag[k]).max(0.0);
            self.prev_mag[k] = m;
        }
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

        if silent {
            bands = [0.0; BANDS];
            levels = Levels::default();
            left = left.map(|_| [0.0; BANDS]);
            right = right.map(|_| [0.0; BANDS]);
        }
        Frame { bands, left, right, levels, auto_gain, silent }
    }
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
}
