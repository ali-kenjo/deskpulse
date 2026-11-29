//! `--mock`: deterministic synthetic data shaped like the real collectors, for UI work,
//! screenshots and GIFs. Never used unless the flag is given.

use crate::audio::dsp::{self, Frame, Levels, BANDS, WAVEFORM_LEN};
use serde_json::{json, Value};
use std::time::Instant;

pub struct Mock {
    t0: Instant,
}

fn wave(t: f64, period: f64, phase: f64) -> f64 {
    0.5 + 0.5 * ((t / period * std::f64::consts::TAU) + phase).sin()
}

impl Default for Mock {
    fn default() -> Self {
        Self::new()
    }
}

impl Mock {
    pub fn new() -> Self {
        Mock { t0: Instant::now() }
    }

    fn t(&self) -> f64 {
        self.t0.elapsed().as_secs_f64()
    }

    pub fn static_cpu(&self) -> Value {
        json!({
            "model": "Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz", "vendor": "GenuineIntel", "codename": "Comet Lake",
            "cores": 4, "threads": 8, "base_mhz": 2500, "max_mhz": 4500, "min_mhz": 800,
            "cache_bytes": { "l1d": 131072, "l1i": 131072, "l2": 1048576, "l3": 8388608 },
            "instruction_sets": ["AVX", "AVX2", "AES-NI", "VT-x", "FMA", "SSE4.2"], "microcode": "0x100",
            "power_limits": [{ "name": "long_term", "watts": 45.0 }, { "name": "short_term", "watts": 135.0 }],
            "mitigations": { "mitigated": 9, "not_affected": 9, "vulnerable": 1, "details": [] },
            "thread_core": [0, 0, 1, 1, 2, 2, 3, 3],
        })
    }

    pub fn cpu(&self, expanded: bool) -> Value {
        let t = self.t();
        let usage = 14.0 + 34.0 * wave(t, 23.0, 0.0) + 6.0 * wave(t, 3.1, 1.0);
        let threads: Vec<f64> = (0..8).map(|i| (usage * (0.5 + wave(t, 5.0 + i as f64, i as f64)) ).clamp(1.0, 100.0).round()).collect();
        let freq: Vec<f64> = (0..8).map(|i| (1200.0 + 2900.0 * wave(t, 7.0 + i as f64, i as f64 * 0.7)).round()).collect();
        let temp = 48.0 + 24.0 * wave(t, 41.0, 0.5);
        let v = json!({
            "usage": (usage * 10.0).round() / 10.0, "user": usage * 0.7, "system": usage * 0.25, "iowait": usage * 0.05,
            "threads": threads, "freq_mhz": freq, "avg_mhz": 2400,
            "temp_package": (temp * 10.0).round() / 10.0,
            "temp_threads": (0..8).map(|i| (temp - 2.0 + (i / 2) as f64).round()).collect::<Vec<_>>(),
            "temp_max": 100.0, "temp_crit": 100.0, "temp_source": "coretemp",
            "load": [1.2, 0.9, 0.7], "uptime_s": 93_784, "process_count": 412, "thread_count": 2210,
            "governor": "powersave", "epp": "balance_performance", "turbo": true,
            "profile": "balanced", "on_battery": false,
            "throttle": { "available": true, "active": false, "count": 0 }, "power_w": 8.0 + 22.0 * wave(t, 17.0, 0.0),
        });
        let _ = expanded;
        v
    }

    pub fn ram(&self) -> Value {
        let t = self.t();
        let total: u64 = 16_000_000_000;
        let used = (total as f64 * (0.36 + 0.1 * wave(t, 60.0, 0.0))) as u64;
        json!({
            "total": total, "used": used, "available": total - used, "free": total / 4, "buffers": 700_000_000u64,
            "cached": 5_000_000_000u64, "shared": 690_000_000u64, "used_pct": (used as f64 / total as f64 * 1000.0).round() / 10.0,
            "swap_total": 4_294_967_296u64, "swap_used": 120_000_000u64, "swap_pct": 2.8,
            "zram": [], "zswap": { "enabled": false, "stored": 0, "pool": 0 },
            "psi": { "some": { "avg10": 0.0, "avg60": 0.0, "avg300": 0.0 }, "full": { "avg10": 0.0, "avg60": 0.0, "avg300": 0.0 } },
        })
    }

    pub fn static_ram(&self) -> Value {
        json!({
            "available": true, "source": "mock", "slot_count": 2, "installed_bytes": 17_179_869_184u64, "max_capacity": 34_359_738_368u64,
            "channel_mode": "dual", "channel_mode_basis": "distinct bank locators", "channel_mode_inferred": true,
            "slots": [
              { "populated": true, "locator": "Bottom-Slot 1 (left)", "bank": "BANK 0", "size": 8_589_934_592u64, "type": "DDR4", "form_factor": "SODIMM", "rated_mts": 3200, "configured_mts": 2933, "manufacturer": "SK Hynix", "part_number": "HMA81GS6DJR8N-XN", "rank": 1, "voltage_v": 1.0, "data_width": 64, "serial": null },
              { "populated": true, "locator": "Bottom-Slot 2 (right)", "bank": "BANK 2", "size": 8_589_934_592u64, "type": "DDR4", "form_factor": "SODIMM", "rated_mts": 3200, "configured_mts": 2933, "manufacturer": "SK Hynix", "part_number": "HMA81GS6DJR8N-XN", "rank": 1, "voltage_v": 1.0, "data_width": 64, "serial": null },
            ],
        })
    }

    pub fn gpu(&self, procs: bool) -> Value {
        let t = self.t();
        let awake = ((t / 30.0) as u64) % 3 == 1;
        let intel = json!({
            "id": "pci:0000:00:02.0", "vendor": "intel", "name": "Intel UHD Graphics", "driver": "i915", "runtime_status": "active",
            "state": "active", "util": (4.0 + 14.0 * wave(t, 19.0, 0.0)).round(), "clock_mhz": (350.0 + 600.0 * wave(t, 19.0, 0.0)).round(),
            "clock_min_mhz": 350, "clock_max_mhz": 1050, "display_attached": true,
        });
        let nv = if awake {
            json!({
                "id": "pci:0000:01:00.0", "vendor": "nvidia", "name": "NVIDIA GeForce GTX 1660 Ti with Max-Q Design", "driver": "nvidia", "runtime_status": "active", "state": "active",
                "util": (35.0 + 40.0 * wave(t, 9.0, 0.0)).round(), "mem_util": 22, "enc_util": 0, "dec_util": 0, "temp": 61, "temp_slowdown": 95, "temp_shutdown": 100,
                "vram_used": 1_900_000_000u64, "vram_total": 6_442_450_944u64, "clock_mhz": 1650, "clock_max_mhz": 2100, "mem_clock_mhz": 6000, "mem_clock_max_mhz": 6001,
                "pstate": "P0", "throttle": [], "power_w": 38.5, "power_limit_w": 60.0, "fan_pct": null, "pcie": { "gen": 3, "width": 16 }, "display_attached": false,
                "static": { "driver_version": "595.99.02", "cuda_version": "13.2", "vbios": "90.16.1F.00.1F", "pcie_max_gen": 3, "pcie_max_width": 16 },
                "processes": if procs { json!([{ "pid": 4242, "name": "glxgears", "vram": 210_000_000u64 }]) } else { Value::Null },
            })
        } else {
            json!({ "id": "pci:0000:01:00.0", "vendor": "nvidia", "name": "NVIDIA GeForce GTX 1660 Ti with Max-Q Design", "driver": "nvidia", "runtime_status": "suspended", "state": "sleeping", "state_label": "Sleeping, power saving", "display_attached": false })
        };
        json!({ "gpus": [intel, nv], "prime_mode": "on-demand" })
    }

    pub fn static_gpu(&self) -> Value {
        json!({ "gpus": [
            { "id": "pci:0000:00:02.0", "vendor": "intel", "name": "Intel UHD Graphics", "driver": "i915", "pci": "0000:00:02.0", "boot_vga": true },
            { "id": "pci:0000:01:00.0", "vendor": "nvidia", "name": "NVIDIA GeForce GTX 1660 Ti with Max-Q Design", "driver": "nvidia", "pci": "0000:01:00.0", "boot_vga": false,
              "nvidia": { "driver_version": "595.99.02", "cuda_version": "13.2", "vbios": "90.16.1F.00.1F", "pcie_max_gen": 3, "pcie_max_width": 16 } },
        ], "prime_mode": "on-demand" })
    }

    pub fn net(&self) -> Value {
        let t = self.t();
        let rx = 40_000.0 + 7_000_000.0 * wave(t, 13.0, 0.0).powi(3) + 90_000.0 * wave(t, 2.0, 1.0);
        let tx = 8_000.0 + 400_000.0 * wave(t, 17.0, 2.0).powi(2);
        json!({
            "primary": "wlo1", "kind": "wifi", "rx_bps": rx.round(), "tx_bps": tx.round(), "gateway": "192.168.178.1", "connected": true,
            "interfaces": [{ "name": "wlo1", "kind": "wifi", "up": true, "rx_bps": rx.round(), "tx_bps": tx.round(), "rx_total": 8_100_000_000u64, "tx_total": 600_000_000u64 }],
            "details": {
                "available": true, "iface": "wlo1", "connection": "Home Wi-Fi", "mac": null,
                "wifi": { "ssid": "Home Wi-Fi", "frequency_mhz": 5180, "band": "5 GHz", "channel": 36, "signal": 67, "link_mbps": 1170, "security": "WPA2", "bssid": null },
                "ipv4": ["192.168.178.42/24"], "ipv6": ["fd00::1c2/64"], "gateway": "192.168.178.1", "dns": ["192.168.178.1"],
                "vpn": { "active": false }, "metered": false,
            },
            "latency": { "gateway_ms": 3.2, "host_ms": 14.8, "host": "1.1.1.1", "method": "icmp" },
            "public_ip": null,
        })
    }

    pub fn procs(&self) -> Value {
        let t = self.t();
        json!({
            "cpu": [
              { "id": "firefox", "name": "Firefox", "icon": "firefox", "count": 38, "cpu_pct": (9.0 + 6.0 * wave(t, 5.0, 0.0)).round(), "cpu_core_pct": 80, "mem": 2_100_000_000u64, "mem_kind": "pss" },
              { "id": "org.gnome.Shell", "name": "GNOME Shell", "icon": "org.gnome.Shell", "count": 1, "cpu_pct": 3.0, "cpu_core_pct": 24, "mem": 540_000_000u64, "mem_kind": "pss" },
              { "id": "code", "name": "Visual Studio Code", "icon": "com.visualstudio.code", "count": 22, "cpu_pct": 2.4, "cpu_core_pct": 19, "mem": 1_300_000_000u64, "mem_kind": "pss" },
              { "id": "org.gnome.Terminal", "name": "Terminal", "icon": "org.gnome.Terminal", "count": 2, "cpu_pct": 0.8, "cpu_core_pct": 6, "mem": 90_000_000u64, "mem_kind": "pss" },
              { "id": "spotify", "name": "Spotify", "icon": "spotify-client", "count": 9, "cpu_pct": 0.6, "cpu_core_pct": 5, "mem": 480_000_000u64, "mem_kind": "pss" },
            ],
            "mem": [
              { "id": "firefox", "name": "Firefox", "icon": "firefox", "count": 38, "cpu_pct": 9.0, "cpu_core_pct": 70, "mem": 2_100_000_000u64, "mem_kind": "pss" },
              { "id": "code", "name": "Visual Studio Code", "icon": "com.visualstudio.code", "count": 22, "cpu_pct": 2.4, "cpu_core_pct": 19, "mem": 1_300_000_000u64, "mem_kind": "pss" },
              { "id": "org.gnome.Shell", "name": "GNOME Shell", "icon": "org.gnome.Shell", "count": 1, "cpu_pct": 3.0, "cpu_core_pct": 24, "mem": 540_000_000u64, "mem_kind": "pss" },
              { "id": "spotify", "name": "Spotify", "icon": "spotify-client", "count": 9, "cpu_pct": 0.6, "cpu_core_pct": 5, "mem": 480_000_000u64, "mem_kind": "pss" },
              { "id": "org.gnome.Terminal", "name": "Terminal", "icon": "org.gnome.Terminal", "count": 2, "cpu_pct": 0.8, "cpu_core_pct": 6, "mem": 90_000_000u64, "mem_kind": "pss" },
            ],
        })
    }

    pub fn media(&self) -> Value {
        let t = self.t();
        json!({
            "present": true, "player": "org.mpris.MediaPlayer2.mock", "identity": "Deskpulse Demo", "status": "Playing",
            "title": "Midnight Signal", "artist": "The Demo Orchestra", "album": "Mock Sessions",
            "length_us": 215_000_000i64, "position_us": ((t * 1e6) as i64) % 215_000_000, "art_path": null,
            "can_next": true, "can_prev": true, "can_play_pause": true,
        })
    }

    /// A synthetic "music" spectrum: bass kicks at 120 bpm over a slowly moving melody.
    pub fn frame(&self, stereo: bool) -> Frame {
        let t = self.t();
        let beat_phase = (t * 2.0).fract();
        let kick = (-beat_phase * 7.0).exp();
        let mut bands = [0.0f32; BANDS];
        let mut left = [0.0f32; BANDS];
        let mut right = [0.0f32; BANDS];
        for i in 0..BANDS {
            let x = i as f64 / BANDS as f64;
            let spectrum_tilt = 0.85 - 0.55 * x;
            let melody = 0.35 * wave(t, 3.7 + (i % 5) as f64 * 0.43, i as f64 * 0.9) + 0.2 * wave(t, 1.3, i as f64 * 0.31);
            let bass = if x < 0.22 { kick * (1.0 - x / 0.22) * 0.55 } else { 0.0 };
            let v = ((melody * spectrum_tilt + bass + 0.08) as f32).clamp(0.0, 1.0);
            bands[i] = v;
            left[i] = (v * (0.8 + 0.2 * wave(t, 6.0, i as f64) as f32)).clamp(0.0, 1.0);
            right[i] = (v * (0.8 + 0.2 * wave(t, 6.0, i as f64 + 3.0) as f32)).clamp(0.0, 1.0);
        }
        let mut waveform = [0.0f32; WAVEFORM_LEN];
        let mut w_left = [0.0f32; WAVEFORM_LEN];
        let mut w_right = [0.0f32; WAVEFORM_LEN];
        let freq1 = 2.0 + 0.5 * wave(t, 7.0, 0.0);
        let freq2 = 5.0 + 1.5 * wave(t, 4.3, 1.1);
        for i in 0..WAVEFORM_LEN {
            let u = i as f64 / WAVEFORM_LEN as f64;
            let base = (std::f64::consts::TAU * (u * freq1)).sin() * (0.45 + 0.35 * kick);
            let harm = (std::f64::consts::TAU * (u * freq2 + t * 0.9)).sin() * 0.22;
            let shimmer = (std::f64::consts::TAU * (u * 11.0 - t * 2.1)).sin() * 0.08;
            let m = (base + harm + shimmer).clamp(-0.98, 0.98) as f32;
            waveform[i] = m;
            let sep = (std::f64::consts::TAU * (u * 3.0 + t * 0.6)).sin() * 0.14;
            w_left[i] = (m + sep as f32).clamp(-0.98, 0.98);
            w_right[i] = (m - sep as f32).clamp(-0.98, 0.98);
        }
        Frame {
            bands,
            left: stereo.then_some(left),
            right: stereo.then_some(right),
            waveform,
            waveform_left: stereo.then_some(w_left),
            waveform_right: stereo.then_some(w_right),
            levels: Levels {
                bass: (0.3 + 0.6 * kick) as f32, low_mid: (0.35 + 0.2 * wave(t, 2.0, 0.0)) as f32,
                high_mid: (0.3 + 0.2 * wave(t, 1.7, 1.0)) as f32, treble: (0.2 + 0.15 * wave(t, 1.1, 2.0)) as f32,
                rms: (0.45 + 0.15 * kick) as f32, peak: (0.6 + 0.3 * kick) as f32, beat: (kick as f32 - 0.5).max(0.0) * 2.0,
            },
            auto_gain: 1.0,
            wave_gain: 1.0,
            silent: false,
        }
    }
}

#[allow(dead_code)]
pub fn band_count() -> usize {
    dsp::BANDS
}
