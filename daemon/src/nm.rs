//! NetworkManager details over D-Bus (no root needed).

use serde_json::{json, Value};
use std::collections::HashMap;
use zbus::{OwnedObjectPath, OwnedVariant};
use zbus::Connection;

const NM: &str = "org.freedesktop.NetworkManager";

async fn proxy<'a>(conn: &'a Connection, path: &str, iface: &str) -> Option<zbus::Proxy<'a>> {
    zbus::Proxy::new(conn, NM, path.to_owned(), iface.to_owned()).await.ok()
}

type Dict = HashMap<String, OwnedVariant>;

/// All properties of one interface in a single round trip (a fraction of the cost of one call per property).
async fn all(conn: &Connection, path: &str, iface: &str) -> Dict {
    let Ok(props) = zbus::fdo::PropertiesProxy::builder(conn).destination(NM).path(path.to_owned()).build().await else { return Dict::new() };
    let Ok(name) = zbus::names::InterfaceName::try_from(iface.to_owned()) else { return Dict::new() };
    props.get_all(name.into()).await.unwrap_or_default().into_iter().collect()
}

fn get<T: TryFrom<OwnedVariant>>(d: &Dict, k: &str) -> Option<T> {
    d.get(k).and_then(|v| T::try_from(v.clone()).ok())
}

fn dict_str(d: &Dict, k: &str) -> Option<String> {
    get::<String>(d, k)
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
    let d = all(conn, path, iface).await;
    let addrs: Vec<Dict> = get(&d, "AddressData").unwrap_or_default();
    let list: Vec<String> = addrs
        .iter()
        .filter_map(|a| {
            let addr = dict_str(a, "address")?;
            Some(match get::<u32>(a, "prefix") {
                Some(p) => format!("{addr}/{p}"),
                None => addr,
            })
        })
        .collect();
    let gw: Option<String> = get::<String>(&d, "Gateway").filter(|g| !g.is_empty());
    let dns: Vec<String> = if v6 {
        let raw: Vec<Vec<u8>> = get(&d, "Nameservers").unwrap_or_default();
        raw.iter()
            .filter(|b| b.len() == 16)
            .map(|b| {
                let mut a = [0u8; 16];
                a.copy_from_slice(b);
                std::net::Ipv6Addr::from(a).to_string()
            })
            .collect()
    } else {
        let nd: Vec<Dict> = get(&d, "NameserverData").unwrap_or_default();
        nd.iter().filter_map(|x| dict_str(x, "address")).collect()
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
    let dd = all(conn, &dp, "org.freedesktop.NetworkManager.Device").await;
    let dtype: u32 = get(&dd, "DeviceType").unwrap_or(0);
    let ac: Option<OwnedObjectPath> = get(&dd, "ActiveConnection");
    let ip4: Option<OwnedObjectPath> = get(&dd, "Ip4Config");
    let ip6: Option<OwnedObjectPath> = get(&dd, "Ip6Config");
    let hw: Option<String> = get(&dd, "HwAddress");

    let mut connection_name = None;
    if let Some(ac) = &ac {
        if ac.as_str() != "/" {
            connection_name = dict_str(&all(conn, ac.as_str(), "org.freedesktop.NetworkManager.Connection.Active").await, "Id");
        }
    }
    let mut out = json!({
        "available": true, "iface": iface, "device_type": dtype,
        "connection": connection_name, "mac": hw,
    });

    if dtype == 2 {
        let wl = all(conn, &dp, "org.freedesktop.NetworkManager.Device.Wireless").await;
        let ap: Option<OwnedObjectPath> = get(&wl, "ActiveAccessPoint");
        let bitrate: Option<u32> = get(&wl, "Bitrate");
        if let Some(ap) = ap.filter(|a| a.as_str() != "/") {
            let a = all(conn, ap.as_str(), "org.freedesktop.NetworkManager.AccessPoint").await;
            let ssid: Vec<u8> = get(&a, "Ssid").unwrap_or_default();
            let freq: u32 = get(&a, "Frequency").unwrap_or(0);
            out["wifi"] = json!({
                "ssid": String::from_utf8_lossy(&ssid), "frequency_mhz": freq, "band": band_of(freq),
                "channel": channel_of(freq), "signal": get::<u8>(&a, "Strength").unwrap_or(0), "link_mbps": bitrate.map(|k| k / 1000),
                "security": security_of(get(&a, "Flags").unwrap_or(0), get(&a, "WpaFlags").unwrap_or(0), get(&a, "RsnFlags").unwrap_or(0)),
                "bssid": dict_str(&a, "HwAddress"),
            });
        }
    }
    let (a4, g4, d4) = ip_config(conn, ip4.as_ref().map(|p| p.as_str()).unwrap_or(""), "org.freedesktop.NetworkManager.IP4Config", false).await;
    let (a6, g6, d6) = ip_config(conn, ip6.as_ref().map(|p| p.as_str()).unwrap_or(""), "org.freedesktop.NetworkManager.IP6Config", true).await;
    out["ipv4"] = json!(a4);
    out["ipv6"] = json!(a6);
    out["gateway"] = json!(g4.or(g6));
    let mut dns = d4;
    dns.extend(d6);
    out["dns"] = json!(dns);

    // VPN and metered flag from the manager.
    let mut vpn = json!({ "active": false });
    let mgr = all(conn, "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager").await;
    let acs: Vec<OwnedObjectPath> = get(&mgr, "ActiveConnections").unwrap_or_default();
    for a in acs {
        let c = all(conn, a.as_str(), "org.freedesktop.NetworkManager.Connection.Active").await;
        let ty = dict_str(&c, "Type");
        if matches!(ty.as_deref(), Some("vpn") | Some("wireguard")) || get::<bool>(&c, "Vpn").unwrap_or(false) {
            vpn = json!({ "active": true, "name": dict_str(&c, "Id"), "type": ty });
            break;
        }
    }
    out["vpn"] = vpn;
    let metered: u32 = get(&mgr, "Metered").unwrap_or(0);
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
