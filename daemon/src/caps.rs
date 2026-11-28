//! Capability report: what was detected, what is missing, why, and how to fix it.

use crate::collect::{cpu, gpu, ram};
use crate::root::Root;
use serde_json::{json, Value};

fn cap(id: &str, label: &str, ok: bool, reason: &str, hint: &str, detail: Value) -> Value {
    json!({
        "id": id, "label": label, "available": ok,
        "reason": if ok { Value::Null } else { json!(reason) },
        "hint": if ok { Value::Null } else { json!(hint) },
        "detail": detail,
    })
}

pub struct CapInputs {
    pub networkmanager: bool,
    pub upower: bool,
    pub power_profiles: bool,
    pub pipewire: bool,
    pub usage_db: bool,
    pub icmp_ok: bool,
    pub rapl_readable: bool,
    pub nvml_failed: bool,
}

fn nvml_lib_present() -> bool {
    unsafe {
        let name = std::ffi::CString::new("libnvidia-ml.so.1").unwrap();
        let h = libc::dlopen(name.as_ptr(), libc::RTLD_LAZY);
        if h.is_null() {
            false
        } else {
            libc::dlclose(h);
            true
        }
    }
}

pub fn icmp_allowed() -> bool {
    unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, libc::IPPROTO_ICMP);
        if fd < 0 {
            false
        } else {
            libc::close(fd);
            true
        }
    }
}

pub fn compute(root: &Root, i: &CapInputs) -> Value {
    let mut v = Vec::new();
    v.push(cap("cpu.usage", "CPU usage and clocks", root.exists("/proc/stat"), "/proc/stat is not readable", "This should always work on Linux.", json!({})));
    let hw = cpu::find_cpu_hwmon(root);
    v.push(cap(
        "cpu.temperature", "CPU temperature", hw.is_some() || cpu::thermal_zone_fallback(root).is_some(),
        "No coretemp/k10temp/zenpower sensor found", "Load the kernel module for your CPU's temperature sensor (coretemp for Intel, k10temp for AMD).",
        json!({ "source": hw.map(|h| h.1) }),
    ));
    let throttle = root.exists("/sys/devices/system/cpu/cpu0/thermal_throttle/core_throttle_count");
    v.push(cap("cpu.throttle", "Thermal throttling counters", throttle, "The kernel exposes no thermal_throttle counters (Intel only)", "AMD CPUs do not provide these counters.", json!({})));
    let rapl_present = root.exists("/sys/class/powercap/intel-rapl:0/energy_uj");
    v.push(cap(
        "cpu.power", "CPU package power (RAPL)", i.rapl_readable,
        if rapl_present { "The energy counter is readable by root only (protection against the Platypus side-channel attack)" } else { "No RAPL energy counter on this CPU" },
        if rapl_present { "Settings → Diagnostics → \"Enable power readings\" (asks for your password, can be undone)." } else { "Not available on this hardware." },
        json!({ "present": rapl_present }),
    ));
    v.push(cap("power.profile", "Power profile", i.power_profiles, "power-profiles-daemon is not running", "Install and start power-profiles-daemon.", json!({})));
    v.push(cap("power.upower", "Battery state (UPower)", i.upower, "UPower is not running", "Install and start upower; polling will not slow down on battery without it.", json!({})));

    let mem = ram::read_hardware(root);
    v.push(cap(
        "ram.hardware", "Memory module details (SMBIOS)", mem.is_some(),
        "SMBIOS memory data is not exposed to normal users on this machine", "Use \"Read memory details\" in Settings → Diagnostics (runs dmidecode once, asks for your password).",
        json!({ "modules": mem.map(|m| m.modules.len()) }),
    ));

    let gpus = gpu::discover(root);
    if gpus.is_empty() {
        v.push(cap("gpu.any", "Graphics devices", false, "No PCI display controller found", "Nothing to show; the GPU widget will say so.", json!({})));
    }
    for g in &gpus {
        let status = root.read_trim(&format!("/sys/bus/pci/devices/{}/power/runtime_status", g.addr));
        let detail = json!({ "pci": g.addr, "driver": g.driver, "runtime_status": status });
        match g.vendor {
            gpu::Vendor::Nvidia => {
                let (ok, reason, hint) = if g.driver != "nvidia" {
                    (false, format!("Driver in use is \"{}\", not the proprietary nvidia driver", g.driver), "Install the NVIDIA driver (Additional Drivers) for utilisation, VRAM and temperature.")
                } else if !nvml_lib_present() || i.nvml_failed {
                    (false, "libnvidia-ml.so.1 could not be loaded".to_string(), "Install the nvidia-utils package matching your driver.")
                } else {
                    (true, String::new(), "")
                };
                v.push(cap("gpu.nvidia", &format!("NVIDIA GPU {}", g.addr), ok, &reason, hint, detail));
                v.push(cap(
                    "gpu.power_state", "dGPU power state (runtime_status)", status.is_some(),
                    "power/runtime_status is not readable", "Without it the dGPU cannot be checked safely, so it will not be queried.", json!({ "status": status }),
                ));
            }
            gpu::Vendor::Amd => {
                let ok = root.exists(&format!("/sys/bus/pci/devices/{}/gpu_busy_percent", g.addr));
                v.push(cap("gpu.amd", &format!("AMD GPU {}", g.addr), ok, "amdgpu sysfs files are missing", "Use the amdgpu kernel driver.", detail));
            }
            gpu::Vendor::Intel => {
                let ok = g.driver == "i915" || g.driver == "xe";
                v.push(cap("gpu.intel", &format!("Intel GPU {}", g.addr), ok, &format!("Driver \"{}\" is neither i915 nor xe", g.driver), "Use the i915 or xe kernel driver.", detail));
            }
            gpu::Vendor::Other => {}
        }
    }

    v.push(cap("net.counters", "Network throughput", root.exists("/sys/class/net"), "/sys/class/net is not readable", "This should always work on Linux.", json!({})));
    v.push(cap("net.networkmanager", "Wi-Fi and connection details (NetworkManager)", i.networkmanager, "NetworkManager is not running", "Start NetworkManager; throughput still works without it.", json!({})));
    v.push(cap("net.latency", "Latency probe (ICMP)", i.icmp_ok, "Unprivileged ICMP is not allowed (net.ipv4.ping_group_range)", "A TCP connect probe is used instead.", json!({ "fallback": "tcp" })));
    v.push(cap("net.usage", "Data usage history", i.usage_db, "The usage database could not be opened", "Check that ~/.local/state/deskpulse is writable.", json!({})));
    v.push(cap("audio.pipewire", "Sound capture (PipeWire)", i.pipewire, "The PipeWire socket was not found", "Use a PipeWire-based session (default on Ubuntu 26.04).", json!({})));
    json!({ "capabilities": v })
}
