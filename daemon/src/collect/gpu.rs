//! GPUs: NVIDIA (NVML), AMD (amdgpu sysfs) and Intel (i915 / xe), with the dGPU
//! power-state check done first: a sleeping GPU is never touched.

use crate::root::Root;
use crate::util::*;
use nvml_wrapper::enum_wrappers::device::{Clock, TemperatureSensor, TemperatureThreshold};
use nvml_wrapper::Nvml;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Vendor {
    Nvidia,
    Amd,
    Intel,
    Other,
}

impl Vendor {
    pub fn from_id(id: u32) -> Vendor {
        match id {
            0x10de => Vendor::Nvidia,
            0x1002 => Vendor::Amd,
            0x8086 => Vendor::Intel,
            _ => Vendor::Other,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Vendor::Nvidia => "nvidia",
            Vendor::Amd => "amd",
            Vendor::Intel => "intel",
            Vendor::Other => "other",
        }
    }
}

#[derive(Clone, Debug)]
pub struct PciGpu {
    pub addr: String,
    pub vendor: Vendor,
    pub vendor_id: u32,
    pub device_id: u32,
    pub driver: String,
    pub card: Option<String>,
    pub boot_vga: bool,
}

impl PciGpu {
    fn dir(&self) -> String {
        format!("/sys/bus/pci/devices/{}", self.addr)
    }
    pub fn id(&self) -> String {
        format!("pci:{}", self.addr)
    }
}

fn parse_hex(s: &str) -> Option<u32> {
    u32::from_str_radix(s.trim().trim_start_matches("0x"), 16).ok()
}

/// All display controllers (PCI class 0x03xxxx).
pub fn discover(root: &Root) -> Vec<PciGpu> {
    let mut out = Vec::new();
    for addr in root.list("/sys/bus/pci/devices") {
        let d = format!("/sys/bus/pci/devices/{addr}");
        let class = root.read_trim(&format!("{d}/class")).and_then(|c| parse_hex(&c)).unwrap_or(0);
        if class >> 16 != 0x03 {
            continue;
        }
        let vendor_id = root.read_trim(&format!("{d}/vendor")).and_then(|c| parse_hex(&c)).unwrap_or(0);
        let device_id = root.read_trim(&format!("{d}/device")).and_then(|c| parse_hex(&c)).unwrap_or(0);
        let card = root
            .list(&format!("{d}/drm"))
            .into_iter()
            .find(|e| e.starts_with("card") && !e.contains('-'));
        out.push(PciGpu {
            driver: root.link_name(&format!("{d}/driver")).unwrap_or_default(),
            vendor: Vendor::from_id(vendor_id),
            vendor_id,
            device_id,
            card,
            boot_vga: root.read_trim(&format!("{d}/boot_vga")).as_deref() == Some("1"),
            addr,
        });
    }
    out
}

/// Look up "vendor / device" names in pci.ids.
pub fn pci_ids_lookup(text: &str, vendor: u32, device: u32) -> Option<(String, String)> {
    let vkey = format!("{vendor:04x}");
    let dkey = format!("\t{device:04x}");
    let mut in_vendor = false;
    let mut vname = String::new();
    for line in text.lines() {
        if line.starts_with('#') || line.is_empty() {
            continue;
        }
        if !line.starts_with('\t') {
            if in_vendor {
                return None;
            }
            if let Some(rest) = line.strip_prefix(&vkey) {
                in_vendor = true;
                vname = rest.trim().to_string();
            }
            continue;
        }
        if in_vendor && line.starts_with(&dkey) && !line.starts_with("\t\t") {
            return Some((vname, line[dkey.len()..].trim().to_string()));
        }
    }
    None
}

/// "TU116M [GeForce GTX 1660 Ti Mobile]" → "GeForce GTX 1660 Ti Mobile"
pub fn friendly_gpu_name(vendor: Vendor, raw_vendor: &str, raw: &str) -> String {
    let short_vendor = match vendor {
        Vendor::Nvidia => "NVIDIA",
        Vendor::Amd => "AMD",
        Vendor::Intel => "Intel",
        Vendor::Other => raw_vendor,
    };
    let inner = raw.rfind('[').and_then(|s| raw[s + 1..].find(']').map(|e| raw[s + 1..s + 1 + e].to_string()));
    let name = inner.unwrap_or_else(|| raw.to_string());
    if name.starts_with(short_vendor) || vendor == Vendor::Nvidia && name.starts_with("GeForce") {
        name
    } else if vendor == Vendor::Intel {
        format!("Intel {name}")
    } else if vendor == Vendor::Amd {
        format!("AMD {name}")
    } else {
        name
    }
}

fn pci_name(root: &Root, g: &PciGpu) -> String {
    for p in ["/usr/share/hwdata/pci.ids", "/usr/share/misc/pci.ids"] {
        // Read through the root so fixtures carry their own pci.ids and never see the host's.
        if let Some(text) = root.read(p)
            && let Some((v, d)) = pci_ids_lookup(&text, g.vendor_id, g.device_id) {
                return friendly_gpu_name(g.vendor, &v, &d);
            }
    }
    format!("{} GPU {:04x}:{:04x}", g.vendor.as_str(), g.vendor_id, g.device_id)
}

pub fn prime_mode(root: &Root) -> Option<String> {
    root.read_trim("/etc/prime-discrete")
}

/// True if any connector of this card is connected (the GPU then drives a display and cannot sleep).
fn display_attached(root: &Root, card: &Option<String>) -> bool {
    let Some(card) = card else { return false };
    root.list("/sys/class/drm")
        .iter()
        .filter(|e| e.starts_with(&format!("{card}-")))
        .any(|c| root.read_trim(&format!("/sys/class/drm/{c}/status")).as_deref() == Some("connected"))
}

fn proc_name(root: &Root, pid: u32) -> String {
    root.read_trim(&format!("/proc/{pid}/comm")).unwrap_or_else(|| format!("pid {pid}"))
}

#[derive(Default)]
struct GpuState {
    name: Option<String>,
    last_nvml: Option<Instant>,
    cached: Option<Value>,
    idle_streak: u32,
    rc6_prev: Option<(u64, Instant)>,
    nvidia_static: Option<Value>,
    limits: Option<Value>,
    limits_at: Option<Instant>,
    busy: bool,
}

pub struct Gpus {
    root: Root,
    gpus: Vec<PciGpu>,
    state: HashMap<String, GpuState>,
    nvml: Option<Nvml>,
    nvml_failed: bool,
    /// After a failed NVML init: when to try again.
    nvml_retry_at: Option<Instant>,
    fdinfo_prev: HashMap<(String, u32, String), (u64, Instant)>,
}

/// Wait before a failed NVML init is tried again.
const NVML_RETRY: Duration = Duration::from_secs(60);

/// Keep libnvidia-ml loaded for the life of the process.
///
/// nvml-wrapper loads the library in every `Nvml::init()` and unloads it when the handle is dropped.
/// libnvidia-ml opens an eventfd when it is loaded and never closes it, so every load/unload leaks one
/// file descriptor. The handle is released after each idle poll (every ~8 s), so the daemon used to
/// run out of descriptors after about two hours: from then on every /proc and /sys read, NVML and the
/// audio capture failed and the widgets went blank. With the library pinned, the dlopen inside
/// `Nvml::init()` only takes another reference and nvmlInit/nvmlShutdown reuse the same state.
///
/// Returns whether the library could be loaded. Only the first call tries.
pub fn pin_nvml_library() -> bool {
    static PINNED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *PINNED.get_or_init(|| {
        // SAFETY: constant NUL-terminated name; the handle is deliberately never closed.
        // Same flags as libloading uses inside nvml-wrapper, plus NODELETE.
        let handle = unsafe { libc::dlopen(c"libnvidia-ml.so.1".as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL | libc::RTLD_NODELETE) };
        !handle.is_null()
    })
}

impl Gpus {
    pub fn new(root: &Root) -> Self {
        let gpus = discover(root);
        let mut state = HashMap::new();
        for g in &gpus {
            state.insert(g.id(), GpuState { name: Some(pci_name(root, g)), ..Default::default() });
        }
        Gpus { root: root.clone(), gpus, state, nvml: None, nvml_failed: false, nvml_retry_at: None, fdinfo_prev: HashMap::new() }
    }

    pub fn is_empty(&self) -> bool {
        self.gpus.is_empty()
    }

    pub fn list(&self) -> &[PciGpu] {
        &self.gpus
    }

    pub fn has_nvidia(&self) -> bool {
        self.gpus.iter().any(|g| g.vendor == Vendor::Nvidia)
    }

    pub fn runtime_status(&self, g: &PciGpu) -> String {
        self.root.read_trim(&format!("{}/power/runtime_status", g.dir())).unwrap_or_else(|| "unknown".into())
    }

    pub fn static_info(&self) -> Value {
        let gpus: Vec<Value> = self
            .gpus
            .iter()
            .map(|g| {
                let st = self.state.get(&g.id());
                json!({
                    "id": g.id(), "vendor": g.vendor.as_str(), "name": st.and_then(|s| s.name.clone()),
                    "driver": g.driver, "pci": g.addr, "boot_vga": g.boot_vga,
                    "vendor_id": g.vendor_id, "device_id": g.device_id,
                    "nvidia": st.and_then(|s| s.nvidia_static.clone()),
                })
            })
            .collect();
        json!({ "gpus": gpus, "prime_mode": prime_mode(&self.root) })
    }

    /// `want_procs`: expanded view open (per-process data & full telemetry).
    pub fn sample(&mut self, want_procs: bool) -> Value {
        self.sample_with(want_procs, want_procs)
    }

    /// `want_details`: include extra live metrics (power, mem clock, enc/dec, PCIe) for already-awake GPUs.
    pub fn sample_with(&mut self, want_procs: bool, want_details: bool) -> Value {
        let prime = prime_mode(&self.root);
        let gpus_meta = self.gpus.clone();
        let mut out = Vec::new();
        for g in &gpus_meta {
            out.push(match g.vendor {
                Vendor::Nvidia => self.sample_nvidia(g, want_procs, want_details, prime.as_deref()),
                Vendor::Amd => self.sample_amd(g, want_procs),
                Vendor::Intel => self.sample_intel(g, want_procs),
                Vendor::Other => json!({ "id": g.id(), "vendor": "other", "state": "unsupported" }),
            });
        }
        json!({ "gpus": out, "prime_mode": prime })
    }

    fn base(&self, g: &PciGpu, status: &str) -> Value {
        let st = self.state.get(&g.id());
        json!({
            "id": g.id(), "vendor": g.vendor.as_str(), "name": st.and_then(|s| s.name.clone()),
            "driver": g.driver, "runtime_status": status, "boot_vga": g.boot_vga,
            "display_attached": display_attached(&self.root, &g.card),
        })
    }

    fn sleeping(&self, g: &PciGpu, status: &str) -> Value {
        let mut v = self.base(g, status);
        v["state"] = json!("sleeping");
        v["state_label"] = json!("Sleeping, power saving");
        v
    }

    // ------------------------------------------------------------ NVIDIA

    fn ensure_nvml(&mut self) -> Option<&Nvml> {
        if self.nvml.is_none() && self.nvml_retry_at.is_none_or(|t| Instant::now() >= t) {
            pin_nvml_library();
            match Nvml::init() {
                Ok(n) => {
                    if self.nvml_failed {
                        tracing::info!("NVML is available again");
                    }
                    self.nvml = Some(n);
                    self.nvml_failed = false;
                    self.nvml_retry_at = None;
                }
                Err(e) => {
                    if !self.nvml_failed {
                        tracing::info!("NVML unavailable: {e}");
                    }
                    // Not for good: the driver may be busy right after a resume or a driver update.
                    self.nvml_failed = true;
                    self.nvml_retry_at = Some(Instant::now() + NVML_RETRY);
                }
            }
        }
        self.nvml.as_ref()
    }

    pub fn nvml_unavailable(&self) -> bool {
        self.nvml_failed
    }

    /// Release any open NVML handle when the daemon goes idle so nothing keeps the device open or consumes RSS.
    pub fn release_nvml(&mut self) {
        self.nvml = None;
        for st in self.state.values_mut() {
            st.busy = false;
        }
    }

    fn sample_nvidia(&mut self, g: &PciGpu, want_procs: bool, want_details: bool, prime: Option<&str>) -> Value {
        // 1. Power state first. Nothing below runs while the GPU is not fully awake.
        let status = self.runtime_status(g);
        if status != "active" && status != "unknown" {
            if let Some(st) = self.state.get_mut(&g.id()) {
                st.cached = None;
                st.idle_streak = 0;
            }
            // Drop our NVML handle so nothing of ours keeps the device referenced.
            self.nvml = None;
            return self.sleeping(g, &status);
        }
        if self.root.is_fixture() {
            // Tests run against fixture trees: never load the real NVML for a pretend GPU.
            let mut v = self.base(g, &status);
            v["state"] = json!("unavailable");
            v["reason"] = json!("NVML is not used with a fixture tree");
            return v;
        }
        if g.driver != "nvidia" {
            let mut v = self.base(g, &status);
            v["state"] = json!("unavailable");
            v["reason"] = json!(format!("Driver in use: {}", if g.driver.is_empty() { "none" } else { &g.driver }));
            v["hint"] = json!("Install the proprietary NVIDIA driver to see detailed readings.");
            return v;
        }
        let attached = display_attached(&self.root, &g.card);
        // A GPU that drives a display (or is forced on by PRIME) can never sleep, so no back-off is needed.
        let can_sleep = !(attached || prime == Some("nvidia"));
        // NVML costs ~21 MB of resident memory and ~10 ms per init, so: while the GPU is busy (or the
        // detail view is open) the handle stays open and readings come every tick; while it is idle
        // the handle only lives during a poll and polls come every ~8 s.
        let was_busy = self.state.get(&g.id()).is_some_and(|s| s.busy);
        let keep_open = want_procs || was_busy;
        // 2. Idle back-off: our own NVML calls reset the runtime-PM autosuspend timer.
        let (idle, last, cached) = {
            let st = self.state.get(&g.id()).cloned_state();
            (st.0, st.1, st.2)
        };
        // Idle compact readings are polled every ~8 s; a busy GPU and the detail view get every tick.
        // (NVML calls cost milliseconds each on laptop GPUs, throttle reasons alone about 30 ms.)
        let min_gap = if keep_open { Duration::ZERO } else { Duration::from_millis(7800) };
        let backoff = can_sleep && !want_procs && idle >= 2;
        if let (Some(t), Some(c)) = (last, cached) {
            let limit = if backoff { Duration::from_secs(12) } else { min_gap };
            if t.elapsed() < limit {
                let mut c = c;
                c["cached"] = json!(true);
                return c;
            }
        }
        if self.ensure_nvml().is_none() {
            let mut v = self.base(g, &status);
            v["state"] = json!("unavailable");
            v["reason"] = json!("NVML (libnvidia-ml) could not be loaded");
            v["hint"] = json!("Install the NVIDIA driver utilities (nvidia-utils) so libnvidia-ml.so.1 is available.");
            return v;
        }
        let mut v = self.base(g, &status);
        let procs_raw: Vec<(u32, Option<u64>)>;
        let refresh_limits = self.state.get(&g.id()).and_then(|s| s.limits_at).is_none_or(|t| t.elapsed() > Duration::from_secs(60));
        let mut new_limits: Option<Value> = None;
        {
            let nvml = self.nvml.as_ref().unwrap();
            // NVML's canonical form has an 8-digit PCI domain ("00000000:01:00.0"); sysfs has 4 digits.
            let bus = format!("0000{}", g.addr);
            let dev = nvml.device_by_pci_bus_id(g.addr.as_str()).or_else(|_| nvml.device_by_pci_bus_id(bus.as_str()));
            let Ok(dev) = dev else {
                v["state"] = json!("unavailable");
                v["reason"] = json!("NVML could not open the device");
                return v;
            };
            v["state"] = json!("active");
            let name = dev.name().ok();
            let util = dev.utilization_rates().ok();
            let temp = dev.temperature(TemperatureSensor::Gpu).ok();
            let mem = dev.memory_info().ok();
            let gfx = dev.clock_info(Clock::Graphics).ok();
            let pstate = dev.performance_state().ok().map(|p| p.as_c());
            v["util"] = json!(util.as_ref().map(|u| u.gpu));
            v["temp"] = json!(temp);
            v["vram_used"] = json!(mem.as_ref().map(|m| m.used));
            v["vram_total"] = json!(mem.as_ref().map(|m| m.total));
            v["clock_mhz"] = json!(gfx);
            v["pstate"] = json!(pstate.map(|p| format!("P{p}")));
            // Limits that practically never change: refreshed once a minute.
            if refresh_limits {
                new_limits = Some(json!({
                    "temp_slowdown": dev.temperature_threshold(TemperatureThreshold::Slowdown).ok(),
                    "temp_shutdown": dev.temperature_threshold(TemperatureThreshold::Shutdown).ok(),
                    "clock_max_mhz": dev.max_clock_info(Clock::Graphics).ok(),
                    "mem_clock_max_mhz": dev.max_clock_info(Clock::Memory).ok(),
                    "power_limit_w": dev.enforced_power_limit().ok().map(|mw| mw as f64 / 1000.0),
                }));
            }
            if want_procs || want_details {
                v["mem_util"] = json!(util.as_ref().map(|u| u.memory));
                v["enc_util"] = json!(dev.encoder_utilization().ok().map(|u| u.utilization));
                v["dec_util"] = json!(dev.decoder_utilization().ok().map(|u| u.utilization));
                v["mem_clock_mhz"] = json!(dev.clock_info(Clock::Memory).ok());
                v["power_w"] = opt_f(dev.power_usage().ok().map(|mw| mw as f64 / 1000.0));
                v["fan_pct"] = json!(dev.fan_speed(0).ok());
                v["pcie"] = json!({ "gen": dev.current_pcie_link_gen().ok(), "width": dev.current_pcie_link_width().ok() });
            }
            if want_procs {
                // `throttle_reasons` costs ~30 ms on laptop GPUs: read only when expanded.
                v["throttle"] = json!(throttle_names(dev.current_throttle_reasons().ok().map(|t| t.bits()).unwrap_or(0)));
            }
            if let Some(n) = name {
                if let Some(st) = self.state.get_mut(&g.id()) {
                    st.name = Some(n.clone());
                }
                v["name"] = json!(n);
            }
            // Static details (only readable while awake), cached once.
            let need_static = self.state.get(&g.id()).is_some_and(|s| s.nvidia_static.is_none());
            if need_static {
                let s = json!({
                    "driver_version": nvml.sys_driver_version().ok(),
                    "cuda_version": nvml.sys_cuda_driver_version().ok().map(|c| format!("{}.{}", c / 1000, (c % 1000) / 10)),
                    "vbios": dev.vbios_version().ok(),
                    "pcie_max_gen": dev.max_pcie_link_gen().ok(),
                    "pcie_max_width": dev.max_pcie_link_width().ok(),
                });
                if let Some(st) = self.state.get_mut(&g.id()) {
                    st.nvidia_static = Some(s);
                }
            }
            if want_procs {
                let mut all: Vec<(u32, Option<u64>)> = Vec::new();
                for list in [dev.running_graphics_processes(), dev.running_compute_processes()].into_iter().flatten() {
                    for p in list {
                        let m = match p.used_gpu_memory {
                            nvml_wrapper::enums::device::UsedGpuMemory::Used(b) => Some(b),
                            _ => None,
                        };
                        if !all.iter().any(|(pid, _)| *pid == p.pid) {
                            all.push((p.pid, m));
                        }
                    }
                }
                procs_raw = all;
            } else {
                procs_raw = Vec::new();
            }
        }
        if let Some(l) = new_limits
            && let Some(st) = self.state.get_mut(&g.id()) {
                st.limits = Some(l);
                st.limits_at = Some(Instant::now());
            }
        if let Some(limits) = self.state.get(&g.id()).and_then(|s| s.limits.clone())
            && let (Some(dst), Some(src)) = (v.as_object_mut(), limits.as_object()) {
                for (k, val) in src {
                    // Detail-only keys are left out of the compact reading.
                    if want_procs || want_details || !matches!(k.as_str(), "mem_clock_max_mhz" | "power_limit_w") {
                        dst.insert(k.clone(), val.clone());
                    }
                }
            }
        if want_procs {
            let procs: Vec<Value> = procs_raw
                .iter()
                .map(|(pid, mem)| json!({ "pid": pid, "name": proc_name(&self.root, *pid), "vram": mem }))
                .collect();
            v["processes"] = json!(procs);
        }
        if let Some(sv) = self.state.get(&g.id()).and_then(|s| s.nvidia_static.clone()) {
            v["static"] = sv;
        }
        // Idle accounting and handle policy.
        let busy = v["util"].as_u64().unwrap_or(0) > 0
            || v["pstate"].as_str().is_some_and(|p| p != "P8" && p != "P12");
        let loaded = v["util"].as_u64().unwrap_or(0) >= 10 || v["pstate"].as_str().is_some_and(|p| !matches!(p, "P8" | "P12" | "P15"));
        let st = self.state.get_mut(&g.id()).unwrap();
        st.last_nvml = Some(Instant::now());
        st.idle_streak = if busy { 0 } else { st.idle_streak + 1 };
        st.busy = loaded;
        st.cached = Some(v.clone());
        if !(want_procs || loaded) {
            self.nvml = None; // release after the poll: frees ~21 MB and never pins the GPU awake
        }
        v
    }

    // ------------------------------------------------------------ AMD

    fn amd_hwmon(&self, g: &PciGpu) -> Option<String> {
        let base = format!("{}/hwmon", g.dir());
        self.root.list(&base).into_iter().find(|h| h.starts_with("hwmon")).map(|h| format!("{base}/{h}"))
    }

    fn sample_amd(&mut self, g: &PciGpu, want_procs: bool) -> Value {
        let status = self.runtime_status(g);
        if status != "active" && status != "unknown" {
            return self.sleeping(g, &status);
        }
        let d = g.dir();
        let mut v = self.base(g, &status);
        v["state"] = json!("active");
        let busy = self.root.read_num::<f64>(&format!("{d}/gpu_busy_percent"));
        let used = self.root.read_num::<u64>(&format!("{d}/mem_info_vram_used"));
        let total = self.root.read_num::<u64>(&format!("{d}/mem_info_vram_total"));
        v["util"] = json!(busy.map(|b| b.round()));
        v["vram_used"] = json!(used);
        v["vram_total"] = json!(total);
        if let Some(h) = self.amd_hwmon(g) {
            let t = |n: u8| self.root.read_num::<f64>(&format!("{h}/temp{n}_input")).map(|x| x / 1000.0);
            v["temp"] = opt_f(t(1)); // edge
            v["temp_junction"] = opt_f(t(2));
            v["temp_memory"] = opt_f(t(3));
            v["temp_slowdown"] = opt_f(self.root.read_num::<f64>(&format!("{h}/temp1_crit")).map(|x| x / 1000.0));
            let p = self
                .root
                .read_num::<f64>(&format!("{h}/power1_average"))
                .or_else(|| self.root.read_num::<f64>(&format!("{h}/power1_input")));
            v["power_w"] = opt_f(p.map(|x| x / 1e6));
            v["power_limit_w"] = opt_f(self.root.read_num::<f64>(&format!("{h}/power1_cap")).map(|x| x / 1e6));
            v["clock_mhz"] = json!(self.root.read_num::<f64>(&format!("{h}/freq1_input")).map(|x| (x / 1e6).round()));
            v["mem_clock_mhz"] = json!(self.root.read_num::<f64>(&format!("{h}/freq2_input")).map(|x| (x / 1e6).round()));
            let fan_rpm = self.root.read_num::<f64>(&format!("{h}/fan1_input"));
            let pwm = self.root.read_num::<f64>(&format!("{h}/pwm1"));
            v["fan_rpm"] = json!(fan_rpm);
            v["fan_pct"] = json!(pwm.map(|p| (p / 255.0 * 100.0).round()));
        }
        if want_procs {
            v["processes"] = self.fdinfo_processes(g);
        }
        v
    }

    // ------------------------------------------------------------ Intel

    fn sample_intel(&mut self, g: &PciGpu, want_procs: bool) -> Value {
        let status = self.runtime_status(g);
        if status != "active" && status != "unknown" {
            return self.sleeping(g, &status);
        }
        let mut v = self.base(g, &status);
        v["state"] = json!("active");
        let card = g.card.clone().unwrap_or_else(|| "card0".into());
        let drm = format!("/sys/class/drm/{card}");
        let dev = g.dir();
        let (cur, act, min, max, rc6);
        if g.driver == "xe" {
            let f = format!("{dev}/tile0/gt0/freq0");
            cur = self.root.read_num::<f64>(&format!("{f}/cur_freq"));
            act = self.root.read_num::<f64>(&format!("{f}/act_freq"));
            min = self.root.read_num::<f64>(&format!("{f}/min_freq"));
            max = self.root.read_num::<f64>(&format!("{f}/max_freq"));
            rc6 = self.root.read_num::<u64>(&format!("{dev}/tile0/gt0/gtidle/idle_residency_ms"));
        } else {
            cur = self.root.read_num::<f64>(&format!("{drm}/gt_cur_freq_mhz"));
            act = self.root.read_num::<f64>(&format!("{drm}/gt_act_freq_mhz")).or_else(|| self.root.read_num::<f64>(&format!("{drm}/gt/gt0/rps_act_freq_mhz")));
            min = self.root.read_num::<f64>(&format!("{drm}/gt_RPn_freq_mhz")).or_else(|| self.root.read_num::<f64>(&format!("{drm}/gt_min_freq_mhz")));
            max = self.root.read_num::<f64>(&format!("{drm}/gt_RP0_freq_mhz")).or_else(|| self.root.read_num::<f64>(&format!("{drm}/gt_max_freq_mhz")));
            rc6 = self
                .root
                .read_num::<u64>(&format!("{drm}/gt/gt0/rc6_residency_ms"))
                .or_else(|| self.root.read_num::<u64>(&format!("{drm}/power/rc6_residency_ms")));
        }
        // Busy % = 100 − RC6 residency share of wall time.
        let now = Instant::now();
        let st = self.state.get_mut(&g.id()).unwrap();
        let mut busy = None;
        if let Some(r) = rc6 {
            if let Some((pr, pt)) = st.rc6_prev {
                let wall = now.duration_since(pt).as_secs_f64() * 1000.0;
                if wall > 50.0 {
                    let idle = r.saturating_sub(pr) as f64;
                    busy = Some((100.0 * (1.0 - idle / wall)).clamp(0.0, 100.0));
                }
            }
            st.rc6_prev = Some((r, now));
        }
        v["util"] = json!(busy.map(|b| b.round()));
        v["clock_mhz"] = json!(act.or(cur));
        v["clock_requested_mhz"] = json!(cur);
        v["clock_min_mhz"] = json!(min);
        v["clock_max_mhz"] = json!(max);
        if want_procs {
            v["processes"] = self.fdinfo_processes(g);
        }
        v
    }

    // ------------------------------------------------------------ DRM fdinfo

    /// Per-process engine use from DRM fdinfo (the way nvtop does it). Expanded view only.
    fn fdinfo_processes(&mut self, g: &PciGpu) -> Value {
        let now = Instant::now();
        let mut by_pid: HashMap<u32, (Option<f64>, u64)> = HashMap::new();
        let mut seen_keys: HashSet<(String, u32, String)> = HashSet::new();
        for pid_s in self.root.list("/proc") {
            let Ok(pid) = pid_s.parse::<u32>() else { continue };
            let fddir = format!("/proc/{pid}/fdinfo");
            let mut clients: HashMap<String, (u64, u64)> = HashMap::new(); // client-id → (engine ns, mem bytes)
            for fd in self.root.list(&fddir) {
                let Some(text) = self.root.read(&format!("{fddir}/{fd}")) else { continue };
                if !text.contains("drm-driver:") {
                    continue;
                }
                let kv = kv_lines(&text, ':');
                let get = |k: &str| kv.iter().find(|(a, _)| a == k).map(|(_, b)| b.clone());
                if get("drm-pdev").is_none_or(|p| p != g.addr) {
                    continue;
                }
                let Some(client) = get("drm-client-id") else { continue };
                let engine: u64 = kv
                    .iter()
                    .filter(|(k, _)| k.starts_with("drm-engine-") && !k.contains("capacity"))
                    .filter_map(|(_, v)| v.split_whitespace().next()?.parse::<u64>().ok())
                    .max()
                    .unwrap_or(0);
                let mem: u64 = kv
                    .iter()
                    .filter(|(k, _)| k.starts_with("drm-total-") || k == "drm-memory-vram")
                    .filter_map(|(_, v)| kib_or_bytes(v))
                    .max()
                    .unwrap_or(0);
                clients.insert(client, (engine, mem));
            }
            for (client, (engine, mem)) in clients {
                let key = (g.addr.clone(), pid, client.clone());
                let pct = match self.fdinfo_prev.get(&key) {
                    Some((pe, pt)) => {
                        let wall = now.duration_since(*pt).as_nanos() as f64;
                        if wall > 0.0 { Some((100.0 * engine.saturating_sub(*pe) as f64 / wall).clamp(0.0, 100.0)) } else { None }
                    }
                    None => None,
                };
                self.fdinfo_prev.insert(key.clone(), (engine, now));
                seen_keys.insert(key);
                let e = by_pid.entry(pid).or_insert((None, 0));
                e.0 = match (e.0, pct) {
                    (Some(a), Some(b)) => Some(a + b),
                    (a, b) => a.or(b),
                };
                e.1 += mem;
            }
        }
        // Only prune stale entries for THIS GPU so multi-GPU systems do not wipe each other's history.
        self.fdinfo_prev.retain(|k, _| k.0 != g.addr || seen_keys.contains(k));
        let mut found: Vec<Value> = by_pid
            .into_iter()
            .map(|(pid, (pct, mem))| json!({ "pid": pid, "name": proc_name(&self.root, pid), "engine_pct": pct.map(|p| round1(p.min(100.0))), "mem": mem }))
            .collect();
        found.sort_by(|a, b| b["engine_pct"].as_f64().unwrap_or(0.0).partial_cmp(&a["engine_pct"].as_f64().unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
        found.truncate(10);
        Value::Array(found)
    }
}

fn kib_or_bytes(v: &str) -> Option<u64> {
    let mut it = v.split_whitespace();
    let n: u64 = it.next()?.parse().ok()?;
    Some(match it.next() {
        Some("KiB") => n * 1024,
        Some("MiB") => n * 1024 * 1024,
        _ => n,
    })
}

pub fn throttle_names(bits: u64) -> Vec<&'static str> {
    let table: [(u64, &str); 8] = [
        (0x01, "Idle"),
        (0x02, "Application clocks"),
        (0x04, "Software power cap"),
        (0x08, "Hardware slowdown"),
        (0x20, "Software thermal slowdown"),
        (0x40, "Hardware thermal slowdown"),
        (0x80, "Power brake"),
        (0x100, "Display clock setting"),
    ];
    table.iter().filter(|(b, _)| bits & b != 0).map(|(_, n)| *n).collect()
}

// Helper to copy needed fields out of the state map without holding a borrow.
trait ClonedState {
    fn cloned_state(self) -> (u32, Option<Instant>, Option<Value>);
}
impl ClonedState for Option<&GpuState> {
    fn cloned_state(self) -> (u32, Option<Instant>, Option<Value>) {
        match self {
            Some(s) => (s.idle_streak, s.last_nvml, s.cached.clone()),
            None => (0, None, None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDS: &str = "# comment\n8086  Intel Corporation\n\t9bc4  CometLake-H GT2 [UHD Graphics]\n10de  NVIDIA Corporation\n\t2191  TU116M [GeForce GTX 1660 Ti Mobile]\n\t\t103c 8741  Subsystem\n";

    #[test]
    fn pci_ids() {
        let (v, d) = pci_ids_lookup(IDS, 0x10de, 0x2191).unwrap();
        assert_eq!(v, "NVIDIA Corporation");
        assert_eq!(friendly_gpu_name(Vendor::Nvidia, &v, &d), "GeForce GTX 1660 Ti Mobile");
        let (v, d) = pci_ids_lookup(IDS, 0x8086, 0x9bc4).unwrap();
        assert_eq!(friendly_gpu_name(Vendor::Intel, &v, &d), "Intel UHD Graphics");
        assert!(pci_ids_lookup(IDS, 0x8086, 0x1234).is_none());
    }

    #[test]
    fn throttle_bits() {
        assert_eq!(throttle_names(0x01), vec!["Idle"]);
        assert_eq!(throttle_names(0x44), vec!["Software power cap", "Hardware thermal slowdown"]);
        assert!(throttle_names(0).is_empty());
    }

    #[test]
    fn size_parse() {
        assert_eq!(kib_or_bytes("12 KiB"), Some(12288));
        assert_eq!(kib_or_bytes("5"), Some(5));
    }

    #[test]
    fn hex() {
        assert_eq!(parse_hex("0x10de\n"), Some(0x10de));
        assert_eq!(Vendor::from_id(0x1002), Vendor::Amd);
    }

    #[test]
    fn multi_gpu_fdinfo_history_isolated() {
        let dir = std::env::temp_dir().join(format!("deskpulse-fdinfo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("proc/100/fdinfo")).unwrap();
        std::fs::create_dir_all(dir.join("proc/200/fdinfo")).unwrap();
        std::fs::write(dir.join("proc/100/comm"), "app-intel\n").unwrap();
        std::fs::write(dir.join("proc/200/comm"), "app-amd\n").unwrap();
        std::fs::write(
            dir.join("proc/100/fdinfo/3"),
            "drm-driver:\ti915\ndrm-client-id:\t1\ndrm-pdev:\t0000:00:02.0\ndrm-engine-render:\t10000000 ns\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("proc/200/fdinfo/4"),
            "drm-driver:\tamdgpu\ndrm-client-id:\t1\ndrm-pdev:\t0000:01:00.0\ndrm-engine-gfx:\t20000000 ns\n",
        )
        .unwrap();
        let root = Root::fixture(&dir);
        let mut gpus = Gpus::new(&root);
        let intel = PciGpu { addr: "0000:00:02.0".into(), vendor: Vendor::Intel, vendor_id: 0x8086, device_id: 1, driver: "i915".into(), card: None, boot_vga: true };
        let amd = PciGpu { addr: "0000:01:00.0".into(), vendor: Vendor::Amd, vendor_id: 0x1002, device_id: 2, driver: "amdgpu".into(), card: None, boot_vga: false };

        let _ = gpus.fdinfo_processes(&intel);
        let _ = gpus.fdinfo_processes(&amd);
        // Second sample with higher engine ns: Intel's previous entry must still exist after AMD ran.
        std::fs::write(
            dir.join("proc/100/fdinfo/3"),
            "drm-driver:\ti915\ndrm-client-id:\t1\ndrm-pdev:\t0000:00:02.0\ndrm-engine-render:\t25000000 ns\n",
        )
        .unwrap();
        let p = gpus.fdinfo_processes(&intel);
        assert!(p[0]["engine_pct"].is_number(), "multi-GPU fdinfo must keep per-GPU prev state: {p}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
