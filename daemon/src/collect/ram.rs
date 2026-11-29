//! RAM: /proc/meminfo, pressure (PSI), swap/zram/zswap and SMBIOS module details.

use crate::root::Root;
use crate::util::*;
use serde_json::{json, Value};
use std::collections::HashMap;

pub fn parse_meminfo(text: &str) -> HashMap<String, u64> {
    kv_lines(text, ':')
        .into_iter()
        .filter_map(|(k, v)| kb_to_bytes(&v).map(|b| (k, b)))
        .collect()
}

/// PSI line "some avg10=0.00 avg60=0.00 avg300=0.00 total=15".
pub fn parse_psi(text: &str) -> Value {
    let mut out = serde_json::Map::new();
    for line in text.lines() {
        let mut it = line.split_whitespace();
        let Some(kind) = it.next() else { continue };
        let mut obj = serde_json::Map::new();
        for kv in it {
            if let Some((k, v)) = kv.split_once('=')
                && let Ok(n) = v.parse::<f64>() {
                    obj.insert(k.to_string(), json!(n));
                }
        }
        out.insert(kind.to_string(), Value::Object(obj));
    }
    Value::Object(out)
}

pub fn sample(root: &Root, _expanded: bool) -> Value {
    let m = parse_meminfo(&root.read("/proc/meminfo").unwrap_or_default());
    let g = |k: &str| m.get(k).copied().unwrap_or(0);
    let total = g("MemTotal");
    let free = g("MemFree");
    let available = if m.contains_key("MemAvailable") { g("MemAvailable") } else { free + g("Buffers") + g("Cached") };
    let buffers = g("Buffers");
    let cached = g("Cached") + g("SReclaimable");
    let used = total.saturating_sub(available);
    let swap_total = g("SwapTotal");
    let swap_used = swap_total.saturating_sub(g("SwapFree"));

    // zram devices: disksize and compressed data size.
    let mut zram = Vec::new();
    for b in root.list("/sys/block") {
        if !b.starts_with("zram") {
            continue;
        }
        let disk = root.read_num::<u64>(&format!("/sys/block/{b}/disksize")).unwrap_or(0);
        let mm = root.read_trim(&format!("/sys/block/{b}/mm_stat")).unwrap_or_default();
        let f: Vec<u64> = mm.split_whitespace().filter_map(|x| x.parse().ok()).collect();
        zram.push(json!({ "device": b, "disksize": disk, "orig": f.first(), "compressed": f.get(1), "used": f.get(2) }));
    }
    let zswap_on = root.read_trim("/sys/module/zswap/parameters/enabled").map(|s| s == "Y" || s == "1").unwrap_or(false);

    let psi = root.read("/proc/pressure/memory").map(|s| parse_psi(&s));

    json!({
        "total": total, "used": used, "available": available, "free": free,
        "buffers": buffers, "cached": cached, "shared": g("Shmem"),
        "used_pct": if total > 0 { round1(100.0 * used as f64 / total as f64) } else { 0.0 },
        "swap_total": swap_total, "swap_used": swap_used,
        "swap_pct": if swap_total > 0 { round1(100.0 * swap_used as f64 / swap_total as f64) } else { 0.0 },
        "zram": zram,
        "zswap": { "enabled": zswap_on, "stored": g("Zswapped"), "pool": g("Zswap") },
        "psi": psi,
    })
}

// ---------------------------------------------------------------- hardware

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Module {
    pub locator: String,
    pub bank: String,
    pub size: u64,
    pub kind: String,
    pub form_factor: String,
    pub speed_mts: Option<u32>,
    pub configured_mts: Option<u32>,
    pub manufacturer: String,
    pub part_number: String,
    pub serial: String,
    pub rank: Option<u32>,
    pub voltage_v: Option<f64>,
    pub data_width: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct MemoryHardware {
    pub slots: usize,
    pub max_capacity: Option<u64>,
    pub modules: Vec<Module>,
    pub source: String,
}

/// Parse `E: KEY=VALUE` (udevadm) or `E:KEY=VALUE` (udev db) lines.
pub fn parse_udev_dmi(text: &str) -> MemoryHardware {
    let mut props: HashMap<String, String> = HashMap::new();
    for line in text.lines() {
        let Some(rest) = line.strip_prefix("E:") else { continue };
        if let Some((k, v)) = rest.trim_start().split_once('=') {
            props.insert(k.to_string(), v.to_string());
        }
    }
    let mut hw = MemoryHardware { source: "smbios-udev".into(), ..Default::default() };
    hw.slots = props.get("MEMORY_ARRAY_NUM_DEVICES").and_then(|v| v.parse().ok()).unwrap_or(0);
    hw.max_capacity = props.get("MEMORY_ARRAY_MAX_CAPACITY").and_then(|v| v.parse().ok());
    for i in 0..64 {
        let key = |f: &str| format!("MEMORY_DEVICE_{i}_{f}");
        let Some(size) = props.get(&key("SIZE")).and_then(|v| v.parse::<u64>().ok()) else {
            if props.keys().any(|k| k.starts_with(&format!("MEMORY_DEVICE_{i}_"))) {
                continue;
            }
            break;
        };
        if size == 0 {
            continue;
        }
        let s = |f: &str| props.get(&key(f)).cloned().unwrap_or_default();
        hw.modules.push(Module {
            locator: s("LOCATOR"),
            bank: s("BANK_LOCATOR"),
            size,
            kind: s("TYPE"),
            form_factor: s("FORM_FACTOR"),
            speed_mts: s("SPEED_MTS").parse().ok(),
            configured_mts: s("CONFIGURED_SPEED_MTS").parse().ok(),
            manufacturer: s("MANUFACTURER"),
            part_number: s("PART_NUMBER").trim().to_string(),
            serial: s("SERIAL_NUMBER"),
            rank: s("RANK").parse().ok(),
            voltage_v: normalize_voltage(&s("CONFIGURED_VOLTAGE")),
            data_width: s("DATA_WIDTH").parse().ok(),
        });
    }
    hw
}

/// udev prints whole volts ("1" for a 1.2 V module) or millivolts ("1200"), depending on its version.
/// Only a value that is precise enough to show is kept; "1 V" for DDR4 would just be wrong.
fn normalize_voltage(raw: &str) -> Option<f64> {
    let v: f64 = raw.trim().parse().ok()?;
    if v >= 100.0 {
        Some(v / 1000.0)
    } else if v.fract() != 0.0 && v > 0.0 {
        Some(v)
    } else {
        None
    }
}

fn parse_mb_size(s: &str) -> u64 {
    let mut it = s.split_whitespace();
    let n: u64 = it.next().and_then(|x| x.parse().ok()).unwrap_or(0);
    match it.next() {
        Some("GB") => n << 30,
        Some("MB") => n << 20,
        Some("kB") | Some("KB") => n << 10,
        _ => 0,
    }
}

fn parse_mts(s: &str) -> Option<u32> {
    s.split_whitespace().next()?.parse().ok()
}

/// Parse `dmidecode -t memory` output (the fallback path).
pub fn parse_dmidecode(text: &str) -> MemoryHardware {
    let mut hw = MemoryHardware { source: "dmidecode".into(), ..Default::default() };
    for section in text.split("\n\n") {
        let kv = kv_lines(section, ':');
        if section.contains("Physical Memory Array") {
            let max = kv.iter().find(|(k, _)| k == "Maximum Capacity").map(|(_, v)| parse_mb_size(v));
            hw.max_capacity = max.filter(|m| *m > 0);
            hw.slots = kv.iter().find(|(k, _)| k == "Number Of Devices").and_then(|(_, v)| v.parse().ok()).unwrap_or(0);
        } else if section.contains("Memory Device") && !section.contains("Mapped Address") {
            let get = |k: &str| kv.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone()).unwrap_or_default();
            let size = parse_mb_size(&get("Size"));
            if size == 0 {
                continue;
            }
            hw.modules.push(Module {
                locator: get("Locator"),
                bank: get("Bank Locator"),
                size,
                kind: get("Type"),
                form_factor: get("Form Factor"),
                speed_mts: parse_mts(&get("Speed")),
                configured_mts: parse_mts(&get("Configured Memory Speed")).or_else(|| parse_mts(&get("Configured Clock Speed"))),
                manufacturer: get("Manufacturer"),
                part_number: get("Part Number").trim().to_string(),
                serial: get("Serial Number"),
                rank: get("Rank").parse().ok(),
                voltage_v: get("Configured Voltage").split_whitespace().next().and_then(normalize_voltage),
                data_width: get("Data Width").split_whitespace().next().and_then(|x| x.parse().ok()),
            });
        }
    }
    hw
}

/// Channel token ("ChannelA", "Channel 1", "DIMM_A1" …) → identifier, if any.
fn channel_token(s: &str) -> Option<String> {
    let l = s.to_ascii_lowercase();
    if let Some(p) = l.find("channel") {
        let rest: String = l[p + 7..].chars().skip_while(|c| !c.is_alphanumeric()).take(1).collect();
        if !rest.is_empty() {
            return Some(rest);
        }
    }
    if let Some(rest) = l.strip_prefix("dimm_") {
        return rest.chars().next().map(|c| c.to_string());
    }
    None
}

pub fn channel_mode(modules: &[Module]) -> (Option<&'static str>, &'static str) {
    if modules.is_empty() {
        return (None, "none");
    }
    let tokens: Vec<Option<String>> = modules.iter().map(|m| channel_token(&m.locator).or_else(|| channel_token(&m.bank))).collect();
    if tokens.iter().all(|t| t.is_some()) {
        let mut set: Vec<&String> = tokens.iter().flatten().collect();
        set.sort();
        set.dedup();
        let m = match set.len() {
            1 => "single",
            2 => "dual",
            3 => "triple",
            _ => "quad",
        };
        return (Some(m), "locator names");
    }
    let mut banks: Vec<&str> = modules.iter().map(|m| m.bank.as_str()).collect();
    banks.sort();
    banks.dedup();
    if modules.len() == 1 {
        (Some("single"), "module count")
    } else if banks.len() >= 2 {
        (Some("dual"), "distinct bank locators")
    } else {
        (None, "unknown")
    }
}

pub fn hardware_json(hw: &MemoryHardware, show_serials: bool) -> Value {
    let (mode, basis) = channel_mode(&hw.modules);
    let installed: u64 = hw.modules.iter().map(|m| m.size).sum();
    let mut slots: Vec<Value> = hw
        .modules
        .iter()
        .map(|m| {
            json!({
                "populated": true, "locator": m.locator, "bank": m.bank, "size": m.size, "type": m.kind,
                "form_factor": m.form_factor, "rated_mts": m.speed_mts, "configured_mts": m.configured_mts,
                "manufacturer": m.manufacturer, "part_number": m.part_number, "rank": m.rank,
                "voltage_v": m.voltage_v, "data_width": m.data_width,
                "serial": if show_serials { Value::from(m.serial.clone()) } else { Value::Null },
            })
        })
        .collect();
    for i in hw.modules.len()..hw.slots {
        slots.push(json!({ "populated": false, "locator": format!("Slot {}", i + 1) }));
    }
    json!({
        "available": true, "source": hw.source, "slot_count": hw.slots.max(hw.modules.len()),
        "slots": slots, "installed_bytes": installed, "max_capacity": hw.max_capacity,
        "channel_mode": mode, "channel_mode_basis": basis, "channel_mode_inferred": true,
    })
}

/// Read SMBIOS info that normal users may access. Returns None when absent.
pub fn read_hardware(root: &Root) -> Option<MemoryHardware> {
    let text = root
        .read("/run/udev/data/+dmi:id")
        .or_else(|| root.read("/run/udev/dmi.txt")) // fixture trees
        .or_else(|| {
            if root.is_fixture() {
                return None;
            }
            let out = std::process::Command::new("udevadm")
                .args(["info", "/sys/devices/virtual/dmi/id"])
                .env("LC_ALL", "C")
                .output()
                .ok()?;
            String::from_utf8(out.stdout).ok()
        })?;
    let hw = parse_udev_dmi(&text);
    if hw.modules.is_empty() { None } else { Some(hw) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const UDEV: &str = "E: MEMORY_ARRAY_MAX_CAPACITY=34359738368\nE: MEMORY_DEVICE_0_SIZE=8589934592\nE: MEMORY_DEVICE_0_FORM_FACTOR=SODIMM\nE: MEMORY_DEVICE_0_LOCATOR=Bottom-Slot 1 (left)\nE: MEMORY_DEVICE_0_BANK_LOCATOR=BANK 0\nE: MEMORY_DEVICE_0_TYPE=DDR4\nE: MEMORY_DEVICE_0_SPEED_MTS=3200\nE: MEMORY_DEVICE_0_PART_NUMBER=HMA81GS6DJR8N-XN\nE: MEMORY_DEVICE_0_CONFIGURED_SPEED_MTS=2933\nE: MEMORY_DEVICE_1_SIZE=8589934592\nE: MEMORY_DEVICE_1_LOCATOR=Bottom-Slot 2 (right)\nE: MEMORY_DEVICE_1_BANK_LOCATOR=BANK 2\nE: MEMORY_DEVICE_1_TYPE=DDR4\nE: MEMORY_ARRAY_NUM_DEVICES=2\n";

    #[test]
    fn udev_modules() {
        let hw = parse_udev_dmi(UDEV);
        assert_eq!(hw.modules.len(), 2);
        assert_eq!(hw.slots, 2);
        assert_eq!(hw.modules[0].speed_mts, Some(3200));
        assert_eq!(hw.modules[0].configured_mts, Some(2933));
        assert_eq!(hw.max_capacity, Some(34359738368));
        assert_eq!(channel_mode(&hw.modules), (Some("dual"), "distinct bank locators"));
    }

    #[test]
    fn voltage_is_only_shown_when_it_is_precise() {
        assert_eq!(normalize_voltage("1"), None, "whole volts: 1.2 V DDR4 would read as 1 V");
        assert_eq!(normalize_voltage("1200"), Some(1.2));
        assert_eq!(normalize_voltage("1.35"), Some(1.35));
        assert_eq!(normalize_voltage(""), None);
        assert_eq!(parse_udev_dmi("E: MEMORY_DEVICE_0_SIZE=8589934592\nE: MEMORY_DEVICE_0_CONFIGURED_VOLTAGE=1\n").modules[0].voltage_v, None);
    }

    #[test]
    fn single_soldered_module() {
        let hw = parse_udev_dmi("E: MEMORY_DEVICE_0_SIZE=17179869184\nE: MEMORY_DEVICE_0_FORM_FACTOR=Row of chips\nE: MEMORY_DEVICE_0_TYPE=LPDDR5\nE: MEMORY_ARRAY_NUM_DEVICES=1\n");
        assert_eq!(hw.modules.len(), 1);
        assert_eq!(channel_mode(&hw.modules).0, Some("single"));
        let j = hardware_json(&hw, false);
        assert_eq!(j["slot_count"], 1);
        assert!(j["slots"][0]["serial"].is_null());
    }

    #[test]
    fn empty_slots_are_listed() {
        let hw = parse_udev_dmi("E: MEMORY_DEVICE_0_SIZE=8589934592\nE: MEMORY_DEVICE_0_LOCATOR=ChannelA-DIMM0\nE: MEMORY_ARRAY_NUM_DEVICES=4\n");
        let j = hardware_json(&hw, false);
        assert_eq!(j["slots"].as_array().unwrap().len(), 4);
        assert_eq!(j["slots"][1]["populated"], false);
    }

    #[test]
    fn channel_names() {
        let mk = |l: &str| Module { locator: l.into(), size: 1, ..Default::default() };
        assert_eq!(channel_mode(&[mk("ChannelA-DIMM0"), mk("ChannelB-DIMM0")]).0, Some("dual"));
        assert_eq!(channel_mode(&[mk("ChannelA-DIMM0"), mk("ChannelA-DIMM1")]).0, Some("single"));
    }

    #[test]
    fn dmidecode_parse() {
        let t = "Physical Memory Array\n\tMaximum Capacity: 32 GB\n\tNumber Of Devices: 2\n\nMemory Device\n\tSize: 8 GB\n\tForm Factor: SODIMM\n\tLocator: DIMM A\n\tBank Locator: BANK 0\n\tType: DDR4\n\tSpeed: 3200 MT/s\n\tConfigured Memory Speed: 2933 MT/s\n\tManufacturer: SK Hynix\n\tPart Number: HMA81GS6DJR8N-XN\n\nMemory Device\n\tSize: No Module Installed\n\tLocator: DIMM B\n";
        let hw = parse_dmidecode(t);
        assert_eq!(hw.modules.len(), 1);
        assert_eq!(hw.slots, 2);
        assert_eq!(hw.modules[0].configured_mts, Some(2933));
        assert_eq!(hw.max_capacity, Some(32 << 30));
    }

    #[test]
    fn meminfo_and_psi() {
        let m = parse_meminfo("MemTotal:       16000 kB\nMemAvailable:   8000 kB\n");
        assert_eq!(m["MemTotal"], 16000 * 1024);
        let p = parse_psi("some avg10=0.12 avg60=0.17 avg300=0.19 total=48816396\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n");
        assert_eq!(p["some"]["avg10"], 0.12);
    }
}
