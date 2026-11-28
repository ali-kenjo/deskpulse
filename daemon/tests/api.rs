//! D-Bus integration tests. They must run on a private session bus, never on the real one:
//!     dbus-run-session -- env DESKPULSE_PRIVATE_BUS=1 cargo test --test api -- --test-threads=1
//! (`make test` does this). Without DESKPULSE_PRIVATE_BUS the tests skip themselves.

use futures_lite::StreamExt;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tokio::time::timeout;
use zbus::{OwnedVariant, Variant};
use zbus::{Connection, Proxy};

const NAME: &str = "io.github.ali_kenjo.Deskpulse1";
const PATH: &str = "/io/github/ali_kenjo/Deskpulse1";

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn bus_available() -> bool {
    if std::env::var_os("DESKPULSE_PRIVATE_BUS").is_none() || std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
        eprintln!("skipping: needs a private session bus (dbus-run-session -- env DESKPULSE_PRIVATE_BUS=1 …)");
        return false;
    }
    true
}

fn start(args: &[&str]) -> Daemon {
    let child = Command::new(env!("CARGO_BIN_EXE_deskpulsed")).args(args).stdout(Stdio::null()).stderr(Stdio::null()).spawn().expect("spawn daemon");
    Daemon(child)
}

fn fixture(name: &str) -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures").join(name).to_string_lossy().into_owned()
}

async fn proxy(conn: &Connection) -> Proxy<'static> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(p) = Proxy::new(conn, NAME, PATH, NAME).await
            && p.get_property::<u32>("ApiVersion").await.is_ok() {
                return p;
            }
        assert!(Instant::now() < deadline, "daemon did not appear on the bus");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn opts(topics: &[&str], extra: Vec<(&str, Variant<'static>)>) -> HashMap<String, Variant<'static>> {
    let mut m: HashMap<String, Variant<'static>> = HashMap::new();
    m.insert("topics".into(), Variant::from(topics.iter().map(|s| s.to_string()).collect::<Vec<_>>()));
    m.insert("interval_ms".into(), Variant::from(250u32));
    for (k, v) in extra {
        m.insert(k.into(), v);
    }
    m
}

fn json_of(v: &OwnedVariant) -> serde_json::Value {
    serde_json::from_str(&String::try_from(v.clone()).unwrap()).unwrap()
}

#[tokio::test]
async fn static_info_capabilities_and_snapshots_from_a_fixture() {
    if !bus_available() {
        return;
    }
    let _d = start(&["--sysroot", &fixture("laptop-hybrid")]);
    let conn = Connection::session().await.unwrap();
    let p = proxy(&conn).await;
    assert_eq!(p.get_property::<u32>("ApiVersion").await.unwrap(), 1);

    let info: HashMap<String, OwnedVariant> = p.call("GetStaticInfo", &()).await.unwrap();
    assert!(json_of(&info["cpu"])["model"].as_str().unwrap().contains("i5-10300H"));
    assert!(info.contains_key("ram_hardware") && info.contains_key("gpu"));

    let caps: HashMap<String, OwnedVariant> = p.call("GetCapabilities", &()).await.unwrap();
    assert!(caps.contains_key("cpu.usage"));
    assert_eq!(json_of(&caps["cpu.temperature"])["available"], true);

    let mut signals = p.receive_signal("Snapshot").await.unwrap();
    let id: String = p.call("Subscribe", &(opts(&["cpu", "ram", "gpu", "net"], vec![("expanded", Variant::from(vec!["cpu".to_string()]))]),)).await.unwrap();
    assert!(id.starts_with('s'));
    let mut seen = HashSet::new();
    let res = timeout(Duration::from_secs(8), async {
        while !(seen.contains("cpu") && seen.contains("ram") && seen.contains("gpu")) {
            let msg = signals.next().await.expect("snapshot signal");
            let (data,): (HashMap<String, OwnedVariant>,) = msg.body().deserialize().unwrap();
            for k in data.keys() {
                seen.insert(k.clone());
            }
            if let Some(c) = data.get("cpu") {
                let v = json_of(c);
                assert_eq!(v["threads"].as_array().unwrap().len(), 8);
                assert!(v["process_count"].is_number(), "the expanded flag adds process counts");
            }
        }
    })
    .await;
    assert!(res.is_ok(), "timed out; got {seen:?}");

    tokio::time::sleep(Duration::from_millis(900)).await;
    let hist: Vec<(i64, f64)> = p.call("GetHistory", &("cpu.usage", 60u32)).await.unwrap();
    assert!(!hist.is_empty(), "history fills while subscribed");
    let unknown: Vec<(i64, f64)> = p.call("GetHistory", &("nope", 60u32)).await.unwrap();
    assert!(unknown.is_empty());

    p.call::<_, _, ()>("Unsubscribe", &(id,)).await.unwrap();
    let bad: Result<String, _> = p.call("Subscribe", &(opts(&["bogus"], vec![]),)).await;
    assert!(bad.is_err(), "unknown topics are refused");
    let cfg: Result<(), _> = p.call("SetConfig", &("{not json",)).await;
    assert!(cfg.is_err(), "malformed config is refused");
    p.call::<_, _, ()>("SetConfig", &(r#"{"poll_mode":"normal","ping_host":"192.0.2.1"}"#,)).await.unwrap();
}

#[tokio::test]
async fn mock_spectrum_arrives_with_the_requested_shape() {
    if !bus_available() {
        return;
    }
    let _d = start(&["--mock"]);
    let conn = Connection::session().await.unwrap();
    let p = proxy(&conn).await;
    let mut spectrum = p.receive_signal("Spectrum").await.unwrap();
    let id: String = p
        .call(
            "Subscribe",
            &(opts(
                &[],
                vec![
                    ("audio_source", Variant::from("default")),
                    ("audio_bands", Variant::from(20u32)),
                    ("audio_stereo", Variant::from(true)),
                    ("audio_fps", Variant::from(30u32)),
                ],
            ),),
        )
        .await
        .unwrap();
    let msg = timeout(Duration::from_secs(5), spectrum.next()).await.expect("a spectrum frame in time").unwrap();
    let (sub, bands, right, levels): (String, Vec<u8>, Vec<u8>, HashMap<String, OwnedVariant>) = msg.body().deserialize().unwrap();
    assert_eq!(sub, id);
    assert_eq!(bands.len(), 20);
    assert_eq!(right.len(), 20, "stereo requested, so the right channel is filled");
    for k in ["bass", "lowMid", "highMid", "treble", "rms", "peak", "beat", "silent", "idle"] {
        assert!(levels.contains_key(k), "missing level {k}");
    }
    // The 30 fps cap holds (generous bounds for a busy machine).
    let t0 = Instant::now();
    let mut n = 0;
    while t0.elapsed() < Duration::from_millis(1000) {
        if timeout(Duration::from_millis(200), spectrum.next()).await.is_ok() {
            n += 1;
        }
    }
    assert!((12..=42).contains(&n), "{n} frames in a second at a 30 fps cap");
}

#[tokio::test]
async fn media_controls_usage_and_privileged_actions_are_safe() {
    if !bus_available() {
        return;
    }
    let _d = start(&["--mock"]);
    let conn = Connection::session().await.unwrap();
    let p = proxy(&conn).await;
    p.call::<_, _, ()>("MediaControl", &("", "play_pause")).await.unwrap();
    let usage: String = p.call("GetUsage", &()).await.unwrap();
    assert!(serde_json::from_str::<serde_json::Value>(&usage).unwrap().is_object());
    let bad: Result<(), _> = p.call("ResetUsage", &("everything",)).await;
    assert!(bad.is_err());
    let refused: String = p.call("RunPrivilegedSetup", &("format-disk",)).await.unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&refused).unwrap()["ok"], false, "unknown privileged actions are refused");
}

#[tokio::test]
async fn the_daemon_goes_idle_when_its_only_subscriber_leaves() {
    if !bus_available() {
        return;
    }
    let _d = start(&["--mock"]);
    let observer = Connection::session().await.unwrap();
    let p = proxy(&observer).await;
    let mut snaps = p.receive_signal("Snapshot").await.unwrap();
    {
        let client = Connection::session().await.unwrap();
        let cp = proxy(&client).await;
        let _id: String = cp.call("Subscribe", &(opts(&["cpu"], vec![]),)).await.unwrap();
        timeout(Duration::from_secs(5), snaps.next()).await.expect("first snapshot").unwrap();
    } // the client's connection closes here
    tokio::time::sleep(Duration::from_millis(700)).await;
    while timeout(Duration::from_millis(50), snaps.next()).await.is_ok() {} // drain in-flight signals
    let silent = timeout(Duration::from_millis(2500), snaps.next()).await.is_err();
    assert!(silent, "the daemon kept sampling after its only subscriber left");
}
