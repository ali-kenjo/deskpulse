//! Network throughput from /sys/class/net, default-route detection and addresses.

use crate::root::Root;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Counters {
    pub rx: u64,
    pub tx: u64,
}

/// Interface kind from sysfs hints.
pub fn iface_kind(root: &Root, name: &str) -> &'static str {
    let d = format!("/sys/class/net/{name}");
    if name == "lo" {
        return "loopback";
    }
    if root.exists(&format!("{d}/wireless")) || root.exists(&format!("{d}/phy80211")) {
        return "wifi";
    }
    let uevent = root.read(&format!("{d}/uevent")).unwrap_or_default();
    if uevent.contains("DEVTYPE=wlan") {
        return "wifi";
    }
    if uevent.contains("DEVTYPE=wireguard") || uevent.contains("DEVTYPE=tun") || name.starts_with("tun") || name.starts_with("wg") || name.starts_with("tailscale") {
        return "vpn";
    }
    let virt = std::fs::read_link(root.p(&d)).map(|p| p.to_string_lossy().contains("/virtual/")).unwrap_or(false);
    if virt {
        return "virtual";
    }
    if root.read_trim(&format!("{d}/type")).as_deref() == Some("1") {
        "ethernet"
    } else {
        "other"
    }
}

/// Parse /proc/net/route → (interface, gateway, metric) of default routes.
pub fn parse_default_routes(text: &str) -> Vec<(String, String, u32)> {
    let mut out = Vec::new();
    for line in text.lines().skip(1) {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() < 8 || f[1] != "00000000" {
            continue;
        }
        let gw = u32::from_str_radix(f[2], 16).unwrap_or(0).to_le_bytes();
        let metric = f[6].parse().unwrap_or(0);
        out.push((f[0].to_string(), format!("{}.{}.{}.{}", gw[0], gw[1], gw[2], gw[3]), metric));
    }
    out.sort_by_key(|r| r.2);
    out
}

pub struct Net {
    root: Root,
    prev: HashMap<String, (Counters, Instant)>,
}

impl Net {
    pub fn new(root: &Root) -> Self {
        Net { root: root.clone(), prev: HashMap::new() }
    }

    pub fn counters(&self) -> Vec<(String, Counters)> {
        self.root
            .list("/sys/class/net")
            .into_iter()
            .filter(|n| n != "lo")
            .filter_map(|n| {
                let rx = self.root.read_num::<u64>(&format!("/sys/class/net/{n}/statistics/rx_bytes"))?;
                let tx = self.root.read_num::<u64>(&format!("/sys/class/net/{n}/statistics/tx_bytes"))?;
                Some((n, Counters { rx, tx }))
            })
            .collect()
    }

    pub fn default_iface(&self) -> Option<(String, String)> {
        let routes = parse_default_routes(&self.root.read("/proc/net/route").unwrap_or_default());
        routes.into_iter().next().map(|(i, g, _)| (i, g))
    }

    /// `chosen`: explicit interface from settings ("" or "auto" = default route).
    pub fn sample(&mut self, chosen: &str) -> Value {
        let now = Instant::now();
        let cur = self.counters();
        let default = self.default_iface();
        let mut list = Vec::new();
        let mut rates: HashMap<String, (f64, f64)> = HashMap::new();
        for (name, c) in &cur {
            let (rx_bps, tx_bps) = match self.prev.get(name) {
                Some((p, t)) => {
                    let dt = now.duration_since(*t).as_secs_f64();
                    if dt > 0.05 {
                        // A counter that went down means a reset: treat the new value as the delta.
                        let d = |a: u64, b: u64| if a >= b { a - b } else { a } as f64;
                        (d(c.rx, p.rx) / dt, d(c.tx, p.tx) / dt)
                    } else {
                        (0.0, 0.0)
                    }
                }
                None => (0.0, 0.0),
            };
            rates.insert(name.clone(), (rx_bps, tx_bps));
            let up = self.root.read_trim(&format!("/sys/class/net/{name}/operstate")).unwrap_or_default();
            list.push(json!({
                "name": name, "kind": iface_kind(&self.root, name), "up": up == "up",
                "rx_bps": rx_bps.round(), "tx_bps": tx_bps.round(), "rx_total": c.rx, "tx_total": c.tx,
            }));
        }
        self.prev = cur.into_iter().map(|(n, c)| (n, (c, now))).collect();

        let primary = if !chosen.is_empty() && chosen != "auto" && rates.contains_key(chosen) {
            Some(chosen.to_string())
        } else {
            default.as_ref().map(|d| d.0.clone()).or_else(|| {
                list.iter().find(|i| i["up"] == true).and_then(|i| i["name"].as_str().map(String::from))
            })
        };
        let (rx, tx) = primary.as_ref().and_then(|p| rates.get(p)).copied().unwrap_or((0.0, 0.0));
        let kind = primary.as_ref().map(|p| iface_kind(&self.root, p));
        let gateway = default.and_then(|d| if d.1 == "0.0.0.0" { None } else { Some(d.1) });
        json!({
            "primary": primary, "kind": kind, "rx_bps": rx.round(), "tx_bps": tx.round(),
            "gateway": gateway, "interfaces": list,
            "connected": primary.is_some(),
        })
    }

    pub fn mac(&self, iface: &str) -> Option<String> {
        self.root.read_trim(&format!("/sys/class/net/{iface}/address"))
    }
}

/// IPv4/IPv6 addresses of an interface from getifaddrs.
pub fn addresses(iface: &str) -> (Vec<String>, Vec<String>) {
    let mut v4 = Vec::new();
    let mut v6 = Vec::new();
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) != 0 {
            return (v4, v6);
        }
        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            let name = std::ffi::CStr::from_ptr(ifa.ifa_name).to_string_lossy();
            if name == iface && !ifa.ifa_addr.is_null() {
                match (*ifa.ifa_addr).sa_family as i32 {
                    libc::AF_INET => {
                        let sa = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                        let b = sa.sin_addr.s_addr.to_ne_bytes();
                        v4.push(format!("{}.{}.{}.{}", b[0], b[1], b[2], b[3]));
                    }
                    libc::AF_INET6 => {
                        let sa = &*(ifa.ifa_addr as *const libc::sockaddr_in6);
                        let ip = std::net::Ipv6Addr::from(sa.sin6_addr.s6_addr);
                        v6.push(ip.to_string());
                    }
                    _ => {}
                }
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ifap);
    }
    (v4, v6)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_route_parse() {
        let t = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\nwlo1\t00000000\t0100A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0\neno1\t00000000\t0100A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0\nwlo1\t0000A8C0\t00000000\t0001\t0\t0\t600\t0000FFFF\t0\t0\t0\n";
        let r = parse_default_routes(t);
        assert_eq!(r.len(), 2);
        assert_eq!(r[0], ("eno1".to_string(), "192.168.0.1".to_string(), 100));
    }
}
