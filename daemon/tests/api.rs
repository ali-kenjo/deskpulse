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
    start_env(args, &[])
}

fn start_env(args: &[&str], env: &[(&str, &str)]) -> Daemon {
    let child = Command::new(env!("CARGO_BIN_EXE_deskpulsed")).args(args).envs(env.iter().copied()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().expect("spawn daemon");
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

    // Waveform mode delivers zero-centered (128) PCM samples in bands/right with levels.mode == 1.
    let wid: String = p
        .call(
            "Subscribe",
            &(opts(
                &[],
                vec![
                    ("audio_source", Variant::from("default")),
                    ("audio_mode", Variant::from("waveform")),
                    ("audio_bands", Variant::from(64u32)),
                    ("audio_stereo", Variant::from(true)),
                    ("audio_fps", Variant::from(30u32)),
                ],
            ),),
        )
        .await
        .unwrap();
    let got_wave = timeout(Duration::from_secs(5), async {
        loop {
            let msg = spectrum.next().await.unwrap();
            let (sub, wave, right, lv): (String, Vec<u8>, Vec<u8>, HashMap<String, OwnedVariant>) = msg.body().deserialize().unwrap();
            if sub == wid {
                assert_eq!(wave.len(), 64);
                assert_eq!(right.len(), 64);
                assert_eq!(f64::try_from(lv["mode"].clone()).unwrap(), 1.0);
                assert!(wave.iter().any(|&b| b > 140) && wave.iter().any(|&b| b < 116), "expected oscillating waveform");
                break;
            }
        }
    })
    .await;
    assert!(got_wave.is_ok(), "timed out waiting for waveform frame");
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

/// The privileged actions start pkexec through tokio. zbus runs method handlers on its own executor, where
/// that panicked ("no reactor running") and the call never answered. A fake pkexec on PATH stands in for
/// the real one, so nothing asks for a password.
#[tokio::test]
async fn privileged_actions_answer_instead_of_panicking() {
    if !bus_available() {
        return;
    }
    use std::os::unix::fs::PermissionsExt;
    let root = std::env::temp_dir().join(format!("deskpulse-priv-test-{}", std::process::id()));
    let (bin, cache) = (root.join("bin"), root.join("cache"));
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(&cache).unwrap();
    let fake = bin.join("pkexec");
    std::fs::write(
        &fake,
        "#!/bin/sh\nprintf 'Physical Memory Array\\n\\tMaximum Capacity: 32 GB\\n\\tNumber Of Devices: 2\\n\\nMemory Device\\n\\tSize: 8 GB\\n\\tLocator: DIMM A\\n\\tBank Locator: BANK 0\\n\\tType: DDR4\\n\\tSpeed: 3200 MT/s\\n'\n",
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path = format!("{}:/usr/bin:/bin", bin.display());
    let _d = start_env(&["--mock"], &[("PATH", &path), ("XDG_CACHE_HOME", cache.to_str().unwrap())]);
    let conn = Connection::session().await.unwrap();
    let p = proxy(&conn).await;
    let reply: String = timeout(Duration::from_secs(10), p.call("RunPrivilegedSetup", &("read-memory-details",)))
        .await
        .expect("the call must answer")
        .expect("the call must not fail");
    let v: serde_json::Value = serde_json::from_str(&reply).unwrap();
    assert_eq!(v["ok"], true, "{reply}");
    assert!(cache.join("deskpulse/dmidecode-memory.txt").is_file(), "the result is cached");
    // The daemon is still serving.
    let _: HashMap<String, OwnedVariant> = p.call("GetCapabilities", &()).await.unwrap();
    std::fs::remove_dir_all(&root).ok();
}

/// An MPRIS player that owns its name but never answers a property read, like a frozen app.
struct HungPlayer;

#[zbus::interface(name = "org.mpris.MediaPlayer2.Player")]
impl HungPlayer {
    #[zbus(property)]
    async fn playback_status(&self) -> String {
        futures_lite::future::pending().await
    }
}

/// The engine also sends the audio frames, so waiting on someone else's process there froze the
/// visualizer for as long as that process stayed frozen.
#[tokio::test]
async fn a_frozen_media_player_does_not_stall_the_daemon() {
    if !bus_available() {
        return;
    }
    let _d = start(&["--sysroot", &fixture("laptop-hybrid")]);
    let conn = Connection::session().await.unwrap();
    let p = proxy(&conn).await;
    let player = Connection::session().await.unwrap();
    player.object_server().at("/org/mpris/MediaPlayer2", HungPlayer).await.unwrap();
    player.request_name("org.mpris.MediaPlayer2.hung").await.unwrap();
    let mut snaps = p.receive_signal("Snapshot").await.unwrap();
    let _id: String = p.call("Subscribe", &(opts(&["cpu", "media"], vec![]),)).await.unwrap();
    let t0 = Instant::now();
    let mut n = 0;
    while t0.elapsed() < Duration::from_secs(4) {
        if timeout(Duration::from_millis(1500), snaps.next()).await.is_ok() {
            n += 1;
        }
    }
    assert!(n >= 6, "only {n} snapshots in 4 s while a media player was frozen");
}
