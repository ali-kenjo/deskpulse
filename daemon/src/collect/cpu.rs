//! CPU: usage, clocks, temperatures, throttling, power and static info.

use crate::root::Root;
use crate::util::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Instant;

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct CpuTimes {
    pub user: u64,
    pub nice: u64,
    pub system: u64,
    pub idle: u64,
    pub iowait: u64,
    pub irq: u64,
    pub softirq: u64,
    pub steal: u64,
}

impl CpuTimes {
    pub fn total(&self) -> u64 {
        self.user + self.nice + self.system + self.idle + self.iowait + self.irq + self.softirq + self.steal
    }
    pub fn idle_all(&self) -> u64 {
        self.idle + self.iowait
    }
}

/// Parse /proc/stat into (aggregate, per-thread) jiffies.
pub fn parse_proc_stat(text: &str) -> (CpuTimes, Vec<CpuTimes>) {
    let mut total = CpuTimes::default();
    let mut per = Vec::new();
    for line in text.lines() {
        if !line.starts_with("cpu") {
            continue;
        }
        let mut it = line.split_whitespace();
        let name = it.next().unwrap_or("");
        let n: Vec<u64> = it.take(8).filter_map(|x| x.parse().ok()).collect();
        if n.len() < 4 {
            continue;
        }
        let g = |i: usize| n.get(i).copied().unwrap_or(0);
        let t = CpuTimes {
            user: g(0),
            nice: g(1),
            system: g(2),
            idle: g(3),
            iowait: g(4),
            irq: g(5),
            softirq: g(6),
            steal: g(7),
        };
        if name == "cpu" {
            total = t;
        } else {
            per.push(t);
        }
    }
    (total, per)
}

pub fn usage_pct(prev: &CpuTimes, cur: &CpuTimes) -> f64 {
    let dt = cur.total().saturating_sub(prev.total());
    if dt == 0 {
        return 0.0;
    }
    let di = cur.idle_all().saturating_sub(prev.idle_all());
    100.0 * (1.0 - di as f64 / dt as f64).clamp(0.0, 1.0)
}

fn split_pct(prev: &CpuTimes, cur: &CpuTimes) -> (f64, f64, f64) {
    let dt = cur.total().saturating_sub(prev.total()) as f64;
    if dt <= 0.0 {
        return (0.0, 0.0, 0.0);
    }
    let user = (cur.user + cur.nice).saturating_sub(prev.user + prev.nice) as f64;
    let sys = (cur.system + cur.irq + cur.softirq).saturating_sub(prev.system + prev.irq + prev.softirq) as f64;
    let io = cur.iowait.saturating_sub(prev.iowait) as f64;
    (100.0 * user / dt, 100.0 * sys / dt, 100.0 * io / dt)
}

#[derive(Debug, Default, Clone)]
pub struct CpuInfo {
    pub model: String,
    pub vendor: String,
    pub family: u32,
    pub model_id: u32,
    pub stepping: u32,
    pub microcode: String,
    pub flags: Vec<String>,
    pub mhz: Vec<f64>,
    pub core_ids: Vec<u32>,
    pub processor_count: usize,
}

pub fn parse_cpuinfo(text: &str) -> CpuInfo {
    let mut info = CpuInfo::default();
    for block in text.split("\n\n") {
        let kv = kv_lines(block, ':');
        if kv.is_empty() {
            continue;
        }
        let get = |k: &str| kv.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone());
        if get("processor").is_none() {
            continue;
        }
        info.processor_count += 1;
        if info.model.is_empty() {
            info.model = get("model name").or_else(|| get("Model Name")).unwrap_or_default();
            info.vendor = get("vendor_id").unwrap_or_default();
            info.family = get("cpu family").and_then(|v| v.parse().ok()).unwrap_or(0);
            info.model_id = get("model").and_then(|v| v.parse().ok()).unwrap_or(0);
            info.stepping = get("stepping").and_then(|v| v.parse().ok()).unwrap_or(0);
            info.microcode = get("microcode").unwrap_or_default();
            info.flags = get("flags").unwrap_or_default().split_whitespace().map(String::from).collect();
        }
        if let Some(m) = get("cpu MHz").and_then(|v| v.parse::<f64>().ok()) {
            info.mhz.push(m);
        }
        if let Some(c) = get("core id").and_then(|v| v.parse::<u32>().ok()) {
            info.core_ids.push(c);
        }
    }
    info
}

/// Small lookup of well-known code names; unknown models give None (never guess).
pub fn codename(vendor: &str, family: u32, model: u32, name: &str) -> Option<&'static str> {
    if vendor == "GenuineIntel" && family == 6 {
        return match model {
            0x9E | 0x8E if name.contains("i") => Some("Coffee Lake / Kaby Lake"),
            0xA5 | 0xA6 => Some("Comet Lake"),
            0x8C | 0x8D => Some("Tiger Lake"),
            0x7E | 0x7D => Some("Ice Lake"),
            0x97 | 0x9A => Some("Alder Lake"),
            0xB7 | 0xBA | 0xBF => Some("Raptor Lake"),
            0xAA | 0xAC => Some("Meteor Lake"),
            0xC5 | 0xC6 => Some("Arrow Lake"),
            0xBD => Some("Lunar Lake"),
            0x55 => Some("Skylake-X / Cascade Lake"),
            0x5E | 0x4E => Some("Skylake"),
            _ => None,
        };
    }
    if vendor == "AuthenticAMD" {
        return match (family, model) {
            (0x17, 0x71) => Some("Zen 2 (Matisse)"),
            (0x17, 0x60) => Some("Zen 2 (Renoir)"),
            (0x17, 0x01) => Some("Zen (Summit Ridge)"),
            (0x19, 0x21) => Some("Zen 3 (Vermeer)"),
            (0x19, 0x50) => Some("Zen 3 (Cezanne)"),
            (0x19, 0x61) => Some("Zen 4 (Raphael)"),
            (0x19, 0x44) => Some("Zen 3+ (Rembrandt)"),
            (0x1A, _) => Some("Zen 5"),
            _ => None,
        };
    }
    None
}

#[derive(Debug, Clone, Default)]
pub struct HwmonTemps {
    pub package: Option<f64>,
    pub cores: BTreeMap<u32, f64>,
    pub max: Option<f64>,
    pub crit: Option<f64>,
    pub source: String,
}

/// Find the CPU hwmon device by *name* (never by index).
pub fn find_cpu_hwmon(root: &Root) -> Option<(String, String)> {
    let names = ["coretemp", "k10temp", "zenpower"];
    for h in root.list("/sys/class/hwmon") {
        let dir = format!("/sys/class/hwmon/{h}");
        if let Some(n) = root.read_trim(&format!("{dir}/name"))
            && names.contains(&n.as_str()) {
                return Some((dir, n));
            }
    }
    None
}

pub fn read_hwmon_temps(root: &Root, dir: &str, name: &str) -> HwmonTemps {
    let mut t = HwmonTemps { source: name.to_string(), ..Default::default() };
    for entry in root.list(dir) {
        let Some(idx) = entry.strip_suffix("_input").and_then(|e| e.strip_prefix("temp")) else { continue };
        let Some(val) = root.read_num::<f64>(&format!("{dir}/{entry}")) else { continue };
        let c = val / 1000.0;
        let label = root.read_trim(&format!("{dir}/temp{idx}_label")).unwrap_or_default();
        let max = root.read_num::<f64>(&format!("{dir}/temp{idx}_max")).map(|v| v / 1000.0);
        let crit = root.read_num::<f64>(&format!("{dir}/temp{idx}_crit")).map(|v| v / 1000.0);
        if let Some(rest) = label.strip_prefix("Core ") {
            if let Ok(n) = rest.trim().parse::<u32>() {
                t.cores.insert(n, c);
            }
        } else if label.starts_with("Package") || label == "Tctl" || label == "Tdie" || (label.is_empty() && idx == "1") {
            // Prefer Tdie over Tctl on AMD (Tctl may carry an offset).
            if t.package.is_none() || label == "Tdie" {
                t.package = Some(c);
                t.max = max.or(t.max);
                t.crit = crit.or(t.crit);
            }
        }
    }
    t
}

/// Thermal-zone fallback (x86_pkg_temp or the hottest zone).
pub fn thermal_zone_fallback(root: &Root) -> Option<f64> {
    let mut best: Option<f64> = None;
    for z in root.list("/sys/class/thermal") {
        if !z.starts_with("thermal_zone") {
            continue;
        }
        let ty = root.read_trim(&format!("/sys/class/thermal/{z}/type")).unwrap_or_default();
        if (ty == "x86_pkg_temp" || ty == "cpu_thermal")
            && let Some(v) = root.read_num::<f64>(&format!("/sys/class/thermal/{z}/temp")) {
                best = Some(v / 1000.0);
                break;
            }
    }
    best
}

/// Find the primary RAPL package directory across kernel powercap layouts.
pub fn find_rapl_dir(root: &Root) -> Option<String> {
    ["/sys/class/powercap/intel-rapl:0", "/sys/class/powercap/intel-rapl/intel-rapl:0"]
        .iter()
        .find(|p| root.exists(&format!("{p}/energy_uj")))
        .map(|s| s.to_string())
}

pub struct Cpu {
    root: Root,
    prev_total: CpuTimes,
    prev_threads: Vec<CpuTimes>,
    hwmon: Option<(String, String)>,
    thread_core: Vec<u32>,
    rapl_path: Option<String>,
    rapl_prev: Option<(u64, Instant)>,
    rapl_range: u64,
    throttle_prev: Option<u64>,
    throttle_last_rise: Option<Instant>,
    proc_count_cache: Option<(usize, Instant)>,
}

impl Cpu {
    pub fn new(root: &Root) -> Self {
        let n = root.list("/sys/devices/system/cpu").iter().filter(|e| e.strip_prefix("cpu").is_some_and(|r| r.parse::<u32>().is_ok())).count();
        let thread_core: Vec<u32> = (0..n)
            .map(|i| root.read_num::<u32>(&format!("/sys/devices/system/cpu/cpu{i}/topology/core_id")).unwrap_or(i as u32))
            .collect();
        let rapl = find_rapl_dir(root);
        let rapl_range = rapl
            .as_ref()
            .and_then(|p| root.read_num::<u64>(&format!("{p}/max_energy_range_uj")))
            .unwrap_or(u64::MAX);
        Cpu {
            root: root.clone(),
            prev_total: CpuTimes::default(),
            prev_threads: Vec::new(),
            hwmon: find_cpu_hwmon(root),
            thread_core,
            rapl_path: rapl,
            rapl_prev: None,
            rapl_range,
            throttle_prev: None,
            throttle_last_rise: None,
            proc_count_cache: None,
        }
    }

    pub fn temp_source(&self) -> Option<String> {
        self.hwmon.as_ref().map(|(_, n)| n.clone())
    }

    fn throttle_count(&self) -> Option<u64> {
        let mut sum = 0u64;
        let mut any = false;
        for i in 0..self.thread_core.len() {
            for f in ["core_throttle_count", "package_throttle_count"] {
                if let Some(v) = self.root.read_num::<u64>(&format!("/sys/devices/system/cpu/cpu{i}/thermal_throttle/{f}")) {
                    sum += v;
                    any = true;
                }
            }
        }
        any.then_some(sum)
    }

    /// True when the energy counter is readable (opt-in done).
    pub fn power_readable(&self) -> bool {
        self.rapl_path
            .as_ref()
            .is_some_and(|p| std::fs::read_to_string(self.root.p(&format!("{p}/energy_uj"))).is_ok())
    }

    pub fn sample(&mut self, expanded: bool, on_battery: bool, profile: Option<&str>) -> Value {
        let stat = self.root.read("/proc/stat").unwrap_or_default();
        let (total, threads) = parse_proc_stat(&stat);
        let first = self.prev_threads.is_empty();
        let (usage, user, sys, io) = if first {
            (0.0, 0.0, 0.0, 0.0)
        } else {
            let (u, s, i) = split_pct(&self.prev_total, &total);
            (usage_pct(&self.prev_total, &total), u, s, i)
        };
        let per: Vec<f64> = threads
            .iter()
            .enumerate()
            .map(|(i, t)| match self.prev_threads.get(i) {
                Some(p) if !first => round1(usage_pct(p, t)),
                _ => 0.0,
            })
            .collect();
        self.prev_total = total;
        self.prev_threads = threads;

        let freqs: Vec<f64> = (0..per.len())
            .filter_map(|i| {
                self.root
                    .read_num::<f64>(&format!("/sys/devices/system/cpu/cpu{i}/cpufreq/scaling_cur_freq"))
                    .map(|k| (k / 1000.0).round())
            })
            .collect();
        let freqs = if freqs.len() == per.len() {
            freqs
        } else {
            parse_cpuinfo(&self.root.read("/proc/cpuinfo").unwrap_or_default()).mhz.iter().map(|m| m.round()).collect()
        };
        let avg_mhz = if freqs.is_empty() { None } else { Some(freqs.iter().sum::<f64>() / freqs.len() as f64) };

        let temps = match &self.hwmon {
            Some((dir, name)) => read_hwmon_temps(&self.root, dir, name),
            None => HwmonTemps { package: thermal_zone_fallback(&self.root), source: "thermal_zone".into(), ..Default::default() },
        };
        let pkg_temp = temps.package.or_else(|| {
            if temps.cores.is_empty() { None } else { temps.cores.values().cloned().reduce(f64::max) }
        });
        // Per-thread temperature follows the core the thread belongs to.
        let thread_temps: Vec<Value> = self
            .thread_core
            .iter()
            .map(|c| opt_f(temps.cores.get(c).copied()))
            .collect();

        let loadavg = self.root.read("/proc/loadavg").unwrap_or_default();
        let load: Vec<f64> = loadavg.split_whitespace().take(3).filter_map(|x| x.parse().ok()).collect();
        let threads_total = loadavg
            .split_whitespace()
            .nth(3)
            .and_then(|x| x.split_once('/'))
            .and_then(|(_, t)| t.parse::<u64>().ok());
        let uptime = self
            .root
            .read("/proc/uptime")
            .and_then(|s| s.split_whitespace().next().and_then(|x| x.parse::<f64>().ok()));
        let procs = match self.proc_count_cache {
            Some((n, t)) if !expanded && t.elapsed().as_secs() < 3 => n,
            _ => {
                let n = self.root.list("/proc").iter().filter(|e| e.bytes().all(|b| b.is_ascii_digit())).count();
                self.proc_count_cache = Some((n, Instant::now()));
                n
            }
        };

        let throttle_now = self.throttle_count();
        let mut throttle_active = false;
        if let Some(n) = throttle_now {
            if let Some(p) = self.throttle_prev
                && n > p {
                    self.throttle_last_rise = Some(Instant::now());
                }
            self.throttle_prev = Some(n);
            throttle_active = self.throttle_last_rise.is_some_and(|t| t.elapsed().as_secs() < 15);
        }

        let power_w = self.sample_power();
        let cpu0 = "/sys/devices/system/cpu/cpu0/cpufreq";
        let turbo = if let Some(v) = self.root.read_num::<u8>("/sys/devices/system/cpu/intel_pstate/no_turbo") {
            Some(v == 0)
        } else {
            self.root.read_num::<u8>("/sys/devices/system/cpu/cpufreq/boost").map(|v| v == 1)
        };

        json!({
            "usage": round1(usage),
            "user": round1(user),
            "system": round1(sys),
            "iowait": round1(io),
            "threads": per,
            "freq_mhz": freqs,
            "avg_mhz": avg_mhz.map(|x| x.round()),
            "temp_package": opt_f(pkg_temp),
            "temp_threads": thread_temps,
            "temp_max": opt_f(temps.max),
            "temp_crit": opt_f(temps.crit),
            "temp_source": temps.source,
            "load": load,
            "uptime_s": uptime.map(|u| u.round()),
            "process_count": procs,
            "thread_count": threads_total,
            "governor": self.root.read_trim(&format!("{cpu0}/scaling_governor")),
            "epp": self.root.read_trim(&format!("{cpu0}/energy_performance_preference")),
            "turbo": turbo,
            "profile": profile,
            "on_battery": on_battery,
            "throttle": { "available": throttle_now.is_some(), "active": throttle_active, "count": throttle_now },
            "power_w": opt_f(power_w),
        })
    }

    fn sample_power(&mut self) -> Option<f64> {
        let path = self.rapl_path.as_ref()?;
        let e = std::fs::read_to_string(self.root.p(&format!("{path}/energy_uj"))).ok()?.trim().parse::<u64>().ok()?;
        let now = Instant::now();
        let out = match self.rapl_prev {
            Some((pe, pt)) => {
                let dt = now.duration_since(pt).as_secs_f64();
                let de = if e >= pe { e - pe } else { self.rapl_range.saturating_sub(pe) + e };
                if dt > 0.05 { Some(de as f64 / 1e6 / dt) } else { None }
            }
            None => None,
        };
        self.rapl_prev = Some((e, now));
        out
    }

    pub fn static_info(root: &Root) -> Value {
        let info = parse_cpuinfo(&root.read("/proc/cpuinfo").unwrap_or_default());
        let sys_cpus = root.list("/sys/devices/system/cpu").iter().filter(|e| e.strip_prefix("cpu").is_some_and(|r| r.parse::<u32>().is_ok())).count();
        let threads = info.processor_count.max(info.mhz.len()).max(info.core_ids.len()).max(sys_cpus);
        let mut cores: Vec<u32> = info.core_ids.clone();
        cores.sort_unstable();
        cores.dedup();
        let cpu0 = "/sys/devices/system/cpu/cpu0";
        let max_khz = root.read_num::<f64>(&format!("{cpu0}/cpufreq/cpuinfo_max_freq"));
        let min_khz = root.read_num::<f64>(&format!("{cpu0}/cpufreq/cpuinfo_min_freq"));
        let base_khz = root.read_num::<f64>(&format!("{cpu0}/cpufreq/base_frequency"));

        // Caches: count each cache once by its shared_cpu_list.
        let mut caches: BTreeMap<String, u64> = BTreeMap::new();
        let mut seen: Vec<(String, String)> = Vec::new();
        for i in 0..threads {
            for idx in 0..8 {
                let d = format!("/sys/devices/system/cpu/cpu{i}/cache/index{idx}");
                let (Some(level), Some(ty), Some(size)) = (
                    root.read_trim(&format!("{d}/level")),
                    root.read_trim(&format!("{d}/type")),
                    root.read_trim(&format!("{d}/size")),
                ) else { continue };
                let shared = root.read_trim(&format!("{d}/shared_cpu_list")).unwrap_or_default();
                let key = (format!("{level}{ty}"), shared);
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key);
                let name = match (level.as_str(), ty.as_str()) {
                    ("1", "Data") => "l1d".to_string(),
                    ("1", "Instruction") => "l1i".to_string(),
                    (l, _) => format!("l{l}"),
                };
                *caches.entry(name).or_insert(0) += parse_size_suffix(&size).unwrap_or(0);
            }
        }

        let wanted = [
            ("avx", "AVX"), ("avx2", "AVX2"), ("avx512f", "AVX-512"), ("aes", "AES-NI"), ("sha_ni", "SHA"),
            ("vmx", "VT-x"), ("svm", "AMD-V"), ("fma", "FMA"), ("sse4_2", "SSE4.2"), ("avx_vnni", "AVX-VNNI"),
        ];
        let isa: Vec<&str> = wanted.iter().filter(|(f, _)| info.flags.iter().any(|x| x == f)).map(|(_, n)| *n).collect();

        // Power limits.
        let rapl = find_rapl_dir(root).unwrap_or_else(|| "/sys/class/powercap/intel-rapl:0".to_string());
        let pl = |n: u8| root.read_num::<f64>(&format!("{rapl}/constraint_{n}_power_limit_uw")).map(|v| v / 1e6);
        let pl_name = |n: u8| root.read_trim(&format!("{rapl}/constraint_{n}_name"));
        let mut limits = Vec::new();
        for n in 0..2u8 {
            if let Some(w) = pl(n) {
                limits.push(json!({ "name": pl_name(n), "watts": round1(w) }));
            }
        }

        let vulns: Vec<Value> = root
            .list("/sys/devices/system/cpu/vulnerabilities")
            .iter()
            .filter_map(|n| {
                let v = root.read_trim(&format!("/sys/devices/system/cpu/vulnerabilities/{n}"))?;
                Some(json!({ "name": n, "status": v }))
            })
            .collect();
        let count = |pred: &dyn Fn(&str) -> bool| vulns.iter().filter(|v| pred(v["status"].as_str().unwrap_or(""))).count();
        let mitigated = count(&|s| s.starts_with("Mitigation") || s.contains("Mitigation"));
        let not_affected = count(&|s| s.starts_with("Not affected"));
        let vulnerable = count(&|s| s.starts_with("Vulnerable"));

        json!({
            "model": info.model,
            "vendor": info.vendor,
            "codename": codename(&info.vendor, info.family, info.model_id, &info.model),
            "family": info.family, "model_id": info.model_id, "stepping": info.stepping,
            "cores": cores.len().max(1), "threads": threads,
            "base_mhz": base_khz.map(|k| (k / 1000.0).round()),
            "max_mhz": max_khz.map(|k| (k / 1000.0).round()),
            "min_mhz": min_khz.map(|k| (k / 1000.0).round()),
            "cache_bytes": caches,
            "instruction_sets": isa,
            "microcode": info.microcode,
            "power_limits": limits,
            "mitigations": { "mitigated": mitigated, "not_affected": not_affected, "vulnerable": vulnerable, "details": vulns },
            "thread_core": (0..threads).map(|i| root.read_num::<u32>(&format!("/sys/devices/system/cpu/cpu{i}/topology/core_id")).unwrap_or(i as u32)).collect::<Vec<_>>(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proc_stat_parse_and_usage() {
        let a = "cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 50 0 25 400 25 0 0 0 0 0\ncpu1 50 0 25 400 25 0 0 0 0 0\n";
        let b = "cpu  200 0 100 850 50 0 0 0 0 0\ncpu0 100 0 50 425 25 0 0 0 0 0\ncpu1 100 0 50 425 25 0 0 0 0 0\n";
        let (ta, pa) = parse_proc_stat(a);
        let (tb, pb) = parse_proc_stat(b);
        assert_eq!(pa.len(), 2);
        // 150 busy of 200 total delta.
        assert!((usage_pct(&ta, &tb) - 75.0).abs() < 0.001);
        assert!((usage_pct(&pa[0], &pb[0]) - 75.0).abs() < 0.001);
    }

    #[test]
    fn usage_zero_delta() {
        let t = CpuTimes { idle: 5, ..Default::default() };
        assert_eq!(usage_pct(&t, &t), 0.0);
    }

    #[test]
    fn cpuinfo_parse() {
        let s = "processor\t: 0\nvendor_id\t: GenuineIntel\ncpu family\t: 6\nmodel\t\t: 165\nmodel name\t: Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz\nstepping\t: 2\nmicrocode\t: 0x100\ncpu MHz\t\t: 4296.969\ncore id\t\t: 0\nflags\t\t: fpu avx2 aes vmx\n\nprocessor\t: 1\ncpu MHz\t\t: 800.000\ncore id\t\t: 1\n";
        let i = parse_cpuinfo(s);
        assert_eq!(i.model, "Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz");
        assert_eq!(i.mhz.len(), 2);
        assert_eq!(i.core_ids, vec![0, 1]);
        assert_eq!(codename(&i.vendor, i.family, i.model_id, &i.model), Some("Comet Lake"));
    }

    #[test]
    fn codename_unknown_is_none() {
        assert_eq!(codename("GenuineIntel", 6, 0x01, "x"), None);
        assert_eq!(codename("Other", 1, 1, "x"), None);
    }

    #[test]
    fn cpuinfo_without_mhz_or_core_id_still_counts_processors() {
        let s = "processor\t: 0\nmodel name\t: ARMv8\n\nprocessor\t: 1\nmodel name\t: ARMv8\n";
        let i = parse_cpuinfo(s);
        assert_eq!(i.processor_count, 2);
        assert_eq!(i.model, "ARMv8");
    }
}
