//! NetworkManager details over D-Bus (no root needed).

use serde_json::{json, Value};
use std::collections::HashMap;
use zbus::zvariant::{OwnedObjectPath, OwnedValue};
use zbus::Connection;

const NM: &str = "org.freedesktop.NetworkManager";

async fn proxy<'a>(conn: &'a Connection, path: &str, iface: &str) -> Option<zbus::Proxy<'a>> {
    zbus::Proxy::new(conn, NM, path.to_owned(), iface.to_owned()).await.ok()
}

async fn prop<T>(conn: &Connection, path: &str, iface: &str, name: &str) -> Option<T>
where
    T: TryFrom<OwnedValue>,
{
    let v: OwnedValue = proxy(conn, path, iface).await?.get_property(name).await.ok()?;
    T::try_from(v).ok()
}

type Dict = HashMap<String, OwnedValue>;

fn dict_str(d: &Dict, k: &str) -> Option<String> {
    d.get(k).and_then(|v| String::try_from(v.clone()).ok())
}

pub fn band_of(mhz: u32) -> &'static str {
    if mhz < 3000 {
        "2.4 GHz"
    } else if mhz < 5925 {
        "5 GHz"
    } else {
        "6 GHz"
    }
}

pub fn channel_of(mhz: u32) -> Option<u32> {
    match mhz {
        2484 => Some(14),
        2412..=2472 => Some((mhz - 2407) / 5),
        5160..=5885 => Some((mhz - 5000) / 5),
        5955..=7115 => Some((mhz - 5950) / 5),
        _ => None,
    }
}

/// Human-readable security from NM access-point flags.
pub fn security_of(flags: u32, wpa: u32, rsn: u32) -> &'static str {
    const PSK: u32 = 0x100;
    const X802: u32 = 0x200;
    const SAE: u32 = 0x400;
    const OWE: u32 = 0x800;
    if rsn & SAE != 0 && rsn & PSK != 0 {
        "WPA2/WPA3"
    } else if rsn & SAE != 0 {
        "WPA3"
    } else if rsn & X802 != 0 {
        "WPA2 Enterprise"
    } else if rsn & PSK != 0 {
        "WPA2"
    } else if rsn & OWE != 0 {
        "Enhanced Open"
    } else if wpa != 0 {
        "WPA"
    } else if flags & 1 != 0 {
        "WEP"
    } else {
        "Open"
    }
}

async fn ip_config(conn: &Connection, path: &str, iface: &str, v6: bool) -> (Vec<String>, Option<String>, Vec<String>) {
    if path.is_empty() || path == "/" {
        return (vec![], None, vec![]);
    }
    let addrs: Vec<Dict> = prop(conn, path, iface, "AddressData").await.unwrap_or_default();
    let list: Vec<String> = addrs
        .iter()
        .filter_map(|d| {
            let a = dict_str(d, "address")?;
            let p = d.get("prefix").and_then(|v| u32::try_from(v.clone()).ok());
            Some(match p {
                Some(p) => format!("{a}/{p}"),
                None => a,
            })
        })
        .collect();
    let gw: Option<String> = prop::<String>(conn, path, iface, "Gateway").await.filter(|g| !g.is_empty());
    let dns: Vec<String> = if v6 {
        let raw: Vec<Vec<u8>> = prop(conn, path, iface, "Nameservers").await.unwrap_or_default();
        raw.iter()
            .filter(|b| b.len() == 16)
            .map(|b| {
                let mut a = [0u8; 16];
                a.copy_from_slice(b);
                std::net::Ipv6Addr::from(a).to_string()
            })
            .collect()
    } else {
        let nd: Vec<Dict> = prop(conn, path, iface, "NameserverData").await.unwrap_or_default();
        nd.iter().filter_map(|d| dict_str(d, "address")).collect()
    };
    (list, gw, dns)
}

/// Details for one interface; `available: false` with a reason when NetworkManager is absent.
pub async fn details(conn: &Connection, iface: &str) -> Value {
    let Some(p) = proxy(conn, "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager").await else {
        return unavailable("NetworkManager is not running", "Start NetworkManager or use a distribution that ships it.");
    };
    let dev: OwnedObjectPath = match p.call("GetDeviceByIpIface", &(iface,)).await {
        Ok(d) => d,
        Err(zbus::Error::MethodError(name, _, _)) if name.as_str().ends_with("UnknownMethod") || name.as_str().ends_with("ServiceUnknown") => {
            return unavailable("NetworkManager is not running", "Start NetworkManager.");
        }
        Err(_) => return unavailable("NetworkManager does not manage this interface", "Details come from NetworkManager; plain sysfs counters still work."),
    };
    let dp = dev.as_str().to_string();
    let dev_if = "org.freedesktop.NetworkManager.Device";
    let dtype: u32 = prop(conn, &dp, dev_if, "DeviceType").await.unwrap_or(0);
    let ac: Option<OwnedObjectPath> = prop(conn, &dp, dev_if, "ActiveConnection").await;
    let ip4: Option<OwnedObjectPath> = prop(conn, &dp, dev_if, "Ip4Config").await;
    let ip6: Option<OwnedObjectPath> = prop(conn, &dp, dev_if, "Ip6Config").await;
    let hw: Option<String> = prop(conn, &dp, dev_if, "HwAddress").await;

    let mut connection_name = None;
    if let Some(ac) = &ac {
        if ac.as_str() != "/" {
            connection_name = prop::<String>(conn, ac.as_str(), "org.freedesktop.NetworkManager.Connection.Active", "Id").await;
        }
    }
    let mut out = json!({
        "available": true, "iface": iface, "device_type": dtype,
        "connection": connection_name, "mac": hw,
    });

    if dtype == 2 {
        let wl = "org.freedesktop.NetworkManager.Device.Wireless";
        let ap: Option<OwnedObjectPath> = prop(conn, &dp, wl, "ActiveAccessPoint").await;
        let bitrate: Option<u32> = prop(conn, &dp, wl, "Bitrate").await;
        if let Some(ap) = ap.filter(|a| a.as_str() != "/") {
            let ai = "org.freedesktop.NetworkManager.AccessPoint";
            let ssid: Vec<u8> = prop(conn, ap.as_str(), ai, "Ssid").await.unwrap_or_default();
            let freq: u32 = prop(conn, ap.as_str(), ai, "Frequency").await.unwrap_or(0);
            let strength: u8 = prop(conn, ap.as_str(), ai, "Strength").await.unwrap_or(0);
            let flags: u32 = prop(conn, ap.as_str(), ai, "Flags").await.unwrap_or(0);
            let wpa: u32 = prop(conn, ap.as_str(), ai, "WpaFlags").await.unwrap_or(0);
            let rsn: u32 = prop(conn, ap.as_str(), ai, "RsnFlags").await.unwrap_or(0);
            let bssid: Option<String> = prop(conn, ap.as_str(), ai, "HwAddress").await;
            out["wifi"] = json!({
                "ssid": String::from_utf8_lossy(&ssid), "frequency_mhz": freq, "band": band_of(freq),
                "channel": channel_of(freq), "signal": strength, "link_mbps": bitrate.map(|k| k / 1000),
                "security": security_of(flags, wpa, rsn), "bssid": bssid,
            });
        }
    }
    let ic4 = "org.freedesktop.NetworkManager.IP4Config";
    let ic6 = "org.freedesktop.NetworkManager.IP6Config";
    let (a4, g4, d4) = ip_config(conn, ip4.as_ref().map(|p| p.as_str()).unwrap_or(""), ic4, false).await;
    let (a6, g6, d6) = ip_config(conn, ip6.as_ref().map(|p| p.as_str()).unwrap_or(""), ic6, true).await;
    out["ipv4"] = json!(a4);
    out["ipv6"] = json!(a6);
    out["gateway"] = json!(g4.or(g6));
    let mut dns = d4;
    dns.extend(d6);
    out["dns"] = json!(dns);

    // VPN and metered flag from the manager.
    let mut vpn = json!({ "active": false });
    let acs: Vec<OwnedObjectPath> = prop(conn, "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager", "ActiveConnections").await.unwrap_or_default();
    for a in acs {
        let ai = "org.freedesktop.NetworkManager.Connection.Active";
        let ty: Option<String> = prop(conn, a.as_str(), ai, "Type").await;
        if matches!(ty.as_deref(), Some("vpn") | Some("wireguard")) || prop::<bool>(conn, a.as_str(), ai, "Vpn").await.unwrap_or(false) {
            let id: Option<String> = prop(conn, a.as_str(), ai, "Id").await;
            vpn = json!({ "active": true, "name": id, "type": ty });
            break;
        }
    }
    out["vpn"] = vpn;
    let metered: u32 = prop(conn, "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager", "Metered").await.unwrap_or(0);
    out["metered"] = json!(metered == 1 || metered == 3);
    out
}

fn unavailable(reason: &str, hint: &str) -> Value {
    json!({ "available": false, "reason": reason, "hint": hint })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bands_and_channels() {
        assert_eq!(band_of(2437), "2.4 GHz");
        assert_eq!(band_of(5180), "5 GHz");
        assert_eq!(band_of(6115), "6 GHz");
        assert_eq!(channel_of(2437), Some(6));
        assert_eq!(channel_of(5180), Some(36));
        assert_eq!(channel_of(5955), Some(1));
        assert_eq!(channel_of(100), None);
    }

    #[test]
    fn security_names() {
        assert_eq!(security_of(1, 0, 0x100), "WPA2");
        assert_eq!(security_of(1, 0, 0x400), "WPA3");
        assert_eq!(security_of(1, 0, 0x500), "WPA2/WPA3");
        assert_eq!(security_of(0, 0, 0), "Open");
        assert_eq!(security_of(1, 0, 0), "WEP");
        assert_eq!(security_of(1, 0x100, 0), "WPA");
    }
}
