//! Collector tests against fixture trees: the ones captured from the author's laptop and
//! synthetic trees for machines we do not own (AMD CPU + GPU, Intel Xe, no NVIDIA driver, …).

use deskpulsed::caps::{self, CapInputs};
use deskpulsed::collect::cpu::Cpu;
use deskpulsed::collect::gpu::Gpus;
use deskpulsed::collect::net::Net;
use deskpulsed::collect::ram;
use deskpulsed::root::Root;
use serde_json::Value;
use std::path::PathBuf;

fn fixture(name: &str) -> Root {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures").join(name);
    assert!(p.is_dir(), "missing fixture tree {}", p.display());
    Root::fixture(p)
}

fn gpu_by_vendor<'a>(v: &'a Value, vendor: &str) -> &'a Value {
    v["gpus"].as_array().unwrap().iter().find(|g| g["vendor"] == vendor).unwrap_or_else(|| panic!("no {vendor} GPU in {v}"))
}

#[test]
fn laptop_cpu_static_and_live() {
    let root = fixture("laptop-hybrid");
    let s = Cpu::static_info(&root);
    assert!(s["model"].as_str().unwrap().contains("i5-10300H"));
    assert_eq!(s["cores"], 4);
    assert_eq!(s["threads"], 8);
    assert_eq!(s["codename"], "Comet Lake");
    assert_eq!(s["cache_bytes"]["l1d"], 131072);
    assert_eq!(s["cache_bytes"]["l3"], 8388608);
    assert!(s["instruction_sets"].as_array().unwrap().iter().any(|x| x == "AVX2"));
    assert!(s["mitigations"]["mitigated"].as_u64().unwrap() > 5);
    assert!(!s["power_limits"].as_array().unwrap().is_empty());
    let mut cpu = Cpu::new(&root);
    let _ = cpu.sample(false, false, None);
    let v = cpu.sample(true, false, Some("balanced"));
    assert_eq!(v["temp_source"], "coretemp");
    assert!(v["temp_package"].as_f64().unwrap() > 20.0);
    assert_eq!(v["threads"].as_array().unwrap().len(), 8);
    assert_eq!(v["profile"], "balanced");
    assert_eq!(v["throttle"]["available"], true);
    assert_eq!(v["throttle"]["active"], false);
    assert!(v["power_w"].is_null(), "energy_uj is not readable in a fixture, so power is not available");
    assert!(v["governor"].is_string());
}

#[test]
fn laptop_ram_modules() {
    let root = fixture("laptop-hybrid");
    let hw = ram::read_hardware(&root).expect("smbios data");
    let j = ram::hardware_json(&hw, false);
    assert_eq!(j["slot_count"], 2);
    assert_eq!(j["slots"][0]["type"], "DDR4");
    assert_eq!(j["slots"][0]["form_factor"], "SODIMM");
    assert_eq!(j["slots"][0]["configured_mts"], 2933);
    assert_eq!(j["slots"][0]["rated_mts"], 3200);
    assert_eq!(j["slots"][0]["part_number"], "HMA81GS6DJR8N-XN");
    assert_eq!(j["channel_mode"], "dual");
    assert_eq!(j["channel_mode_inferred"], true);
    assert!(j["slots"][0]["serial"].is_null(), "serial numbers are hidden by default");
    let live = ram::sample(&root, true);
    assert!(live["total"].as_u64().unwrap() > 15_000_000_000);
    assert!(live["used_pct"].as_f64().unwrap() > 0.0);
}

#[test]
fn laptop_gpus_are_found_and_never_queried_in_fixtures() {
    let root = fixture("laptop-hybrid");
    let mut g = Gpus::new(&root);
    assert_eq!(g.list().len(), 2);
    let v = g.sample(false);
    assert_eq!(v["prime_mode"], "on-demand");
    let intel = gpu_by_vendor(&v, "intel");
    assert_eq!(intel["state"], "active");
    assert_eq!(intel["driver"], "i915");
    assert!(intel["clock_max_mhz"].as_f64().unwrap() >= 1000.0);
    assert!(intel["name"].as_str().unwrap().contains("UHD"));
    let nv = gpu_by_vendor(&v, "nvidia");
    // The fixture says "active"; the real NVML must never be loaded for a pretend GPU.
    assert_eq!(nv["state"], "unavailable");
}

#[test]
fn laptop_network_default_route() {
    let root = fixture("laptop-hybrid");
    let mut n = Net::new(&root);
    let _ = n.sample("auto");
    let v = n.sample("auto");
    assert_eq!(v["connected"], true);
    assert_eq!(v["kind"], "wifi");
    assert!(v["gateway"].is_string());
}

#[test]
fn amd_cpu_gpu_and_ddr5() {
    let root = fixture("amd-desktop");
    let s = Cpu::static_info(&root);
    assert!(s["model"].as_str().unwrap().contains("Ryzen 7 5800X"));
    assert_eq!(s["codename"], "Zen 3 (Vermeer)");
    assert!(s["instruction_sets"].as_array().unwrap().iter().any(|x| x == "AMD-V"));
    let mut cpu = Cpu::new(&root);
    let _ = cpu.sample(false, false, None);
    let c = cpu.sample(false, false, None);
    assert_eq!(c["temp_source"], "k10temp");
    assert_eq!(c["temp_package"], 52.0, "Tdie wins over Tctl");
    assert_eq!(c["throttle"]["available"], false, "AMD has no thermal_throttle counters");
    let mut g = Gpus::new(&root);
    let v = g.sample(false);
    let amd = gpu_by_vendor(&v, "amd");
    assert_eq!(amd["state"], "active");
    assert_eq!(amd["util"], 37.0);
    assert_eq!(amd["vram_used"], 2147483648u64);
    assert_eq!(amd["temp"], 44.0);
    assert_eq!(amd["temp_junction"], 47.0);
    assert_eq!(amd["power_w"], 58.0);
    assert_eq!(amd["clock_mhz"], 1850.0);
    assert_eq!(amd["fan_pct"], 40.0);
    // two DDR5 DIMMs in a four-slot board: two empty slots drawn on the slot map
    let hw = ram::hardware_json(&ram::read_hardware(&root).unwrap(), false);
    assert_eq!(hw["slot_count"], 4);
    assert_eq!(hw["slots"].as_array().unwrap().len(), 4);
    assert_eq!(hw["slots"][2]["populated"], false);
    assert_eq!(hw["slots"][0]["type"], "DDR5");
    assert_eq!(hw["channel_mode"], "dual");
}

#[test]
fn desktop_without_battery_and_ethernet_only() {
    let root = fixture("amd-desktop");
    let mut n = Net::new(&root);
    let _ = n.sample("auto");
    let v = n.sample("auto");
    assert_eq!(v["kind"], "ethernet");
    assert_eq!(v["primary"], "enp5s0");
    // No battery node anywhere and the CPU sampler is fine with on_battery = false.
    assert!(!root.exists("/sys/class/power_supply"));
    let mut cpu = Cpu::new(&root);
    let _ = cpu.sample(false, false, None);
    assert_eq!(cpu.sample(false, false, None)["on_battery"], false);
}

#[test]
fn intel_xe_and_soldered_single_module() {
    let root = fixture("intel-xe-laptop");
    let mut g = Gpus::new(&root);
    assert_eq!(g.list()[0].driver, "xe");
    let _ = g.sample(false);
    let v = g.sample(false);
    let intel = gpu_by_vendor(&v, "intel");
    assert_eq!(intel["state"], "active");
    assert_eq!(intel["clock_mhz"], 400.0, "actual frequency is preferred over the requested one");
    assert_eq!(intel["clock_max_mhz"], 2250.0);
    let hw = ram::hardware_json(&ram::read_hardware(&root).unwrap(), false);
    assert_eq!(hw["slot_count"], 1);
    assert_eq!(hw["channel_mode"], "single");
    assert_eq!(hw["slots"][0]["form_factor"], "Row of chips");
    assert_eq!(hw["slots"][0]["type"], "LPDDR5");
}

#[test]
fn nvidia_without_driver_stays_asleep_and_is_explained() {
    let root = fixture("no-nvidia-driver");
    let mut g = Gpus::new(&root);
    let v = g.sample(false);
    let nv = gpu_by_vendor(&v, "nvidia");
    assert_eq!(nv["state"], "sleeping");
    assert_eq!(nv["state_label"], "Sleeping, power saving");
    assert_eq!(nv["runtime_status"], "suspended");
    let report = caps::compute(
        &root,
        &CapInputs { networkmanager: true, upower: true, power_profiles: true, pipewire: true, usage_db: true, icmp_ok: true, rapl_readable: false, nvml_failed: false },
    );
    let nvcap = report["capabilities"].as_array().unwrap().iter().find(|c| c["id"] == "gpu.nvidia").unwrap();
    assert_eq!(nvcap["available"], false);
    assert!(nvcap["reason"].as_str().unwrap().contains("nouveau"));
    assert!(nvcap["hint"].as_str().unwrap().contains("NVIDIA driver"));
}

#[test]
fn missing_sensors_degrade_instead_of_failing() {
    // An empty tree: every collector must still return a value and never panic.
    let dir = std::env::temp_dir().join(format!("deskpulse-empty-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let root = Root::fixture(&dir);
    let mut cpu = Cpu::new(&root);
    let _ = cpu.sample(true, false, None);
    let v = cpu.sample(true, true, None);
    assert!(v["temp_package"].is_null());
    assert!(v["governor"].is_null());
    assert_eq!(ram::sample(&root, true)["total"], 0);
    assert!(ram::read_hardware(&root).is_none());
    let mut g = Gpus::new(&root);
    assert!(g.is_empty());
    assert_eq!(g.sample(true)["gpus"].as_array().unwrap().len(), 0);
    let mut n = Net::new(&root);
    assert_eq!(n.sample("auto")["connected"], false);
    let report = caps::compute(&root, &CapInputs { networkmanager: false, upower: false, power_profiles: false, pipewire: false, usage_db: false, icmp_ok: false, rapl_readable: false, nvml_failed: false });
    for c in report["capabilities"].as_array().unwrap() {
        if c["available"] == false {
            assert!(c["reason"].is_string() && c["hint"].is_string(), "every missing feature explains itself: {c}");
        }
    }
    std::fs::remove_dir_all(&dir).ok();
}
