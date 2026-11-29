//! The D-Bus API `io.github.ali_kenjo.Deskpulse1` (documented in docs/DBUS_API.md).
//!
//! Convention: structured payloads travel as JSON text inside `a{sv}` string variants, so
//! the API stays small and the GJS side only needs `JSON.parse`.

use crate::consts;
use crate::engine::{ov_str, AudioOpts, Cmd, Shared, SubOpts, TOPICS};
use crate::util::lock_or_recover;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::oneshot;
use zbus::message::Header;
use zbus::object_server::SignalEmitter;
use zbus::OwnedVariant;
use zbus::{fdo, interface};

pub struct Iface {
    pub tx: UnboundedSender<Cmd>,
    pub shared: Arc<Shared>,
    pub conn: zbus::Connection,
    /// zbus runs method handlers on its own executor, which is not a tokio runtime: anything that needs
    /// tokio's process or timer support (pkexec, timeouts) must be spawned on this handle.
    pub rt: tokio::runtime::Handle,
}

fn get_strings(o: &HashMap<String, OwnedVariant>, k: &str) -> HashSet<String> {
    o.get(k).and_then(|v| Vec::<String>::try_from(v.clone()).ok()).map(|v| v.into_iter().collect()).unwrap_or_default()
}
fn get_u32(o: &HashMap<String, OwnedVariant>, k: &str) -> Option<u32> {
    o.get(k).and_then(|v| u32::try_from(v.clone()).ok())
}
fn get_f64(o: &HashMap<String, OwnedVariant>, k: &str) -> Option<f64> {
    o.get(k).and_then(|v| f64::try_from(v.clone()).ok())
}
fn get_bool(o: &HashMap<String, OwnedVariant>, k: &str) -> Option<bool> {
    o.get(k).and_then(|v| bool::try_from(v.clone()).ok())
}
fn get_str(o: &HashMap<String, OwnedVariant>, k: &str) -> Option<String> {
    o.get(k).and_then(|v| String::try_from(v.clone()).ok())
}

/// Parse Subscribe/UpdateSubscription options.
pub fn parse_opts(o: &HashMap<String, OwnedVariant>) -> Result<SubOpts, String> {
    let topics: HashSet<String> = get_strings(o, "topics");
    for t in &topics {
        if !TOPICS.contains(&t.as_str()) {
            return Err(format!("unknown topic '{t}'"));
        }
    }
    let expanded: HashSet<String> = get_strings(o, "expanded").into_iter().filter(|t| topics.contains(t)).collect();
    let audio = get_str(o, "audio_source").map(|source| AudioOpts {
        source,
        bands: get_u32(o, "audio_bands").unwrap_or(32).clamp(4, 256) as usize,
        fmin: get_f64(o, "audio_fmin").unwrap_or(30.0).clamp(20.0, 15_000.0) as f32,
        fmax: get_f64(o, "audio_fmax").unwrap_or(16_000.0).clamp(100.0, 20_000.0) as f32,
        stereo: get_bool(o, "audio_stereo").unwrap_or(false),
        fps: get_u32(o, "audio_fps").unwrap_or(60).clamp(10, 60),
        gain: get_f64(o, "audio_gain").unwrap_or(0.0).clamp(0.0, 8.0) as f32,
        waveform: get_str(o, "audio_mode").as_deref() == Some("waveform"),
    });
    Ok(SubOpts {
        topics,
        expanded,
        interval_ms: get_u32(o, "interval_ms").unwrap_or(1000).clamp(250, 60_000),
        audio,
        want_procs: get_bool(o, "want_procs").unwrap_or(false),
        want_latency: get_bool(o, "want_latency").unwrap_or(false),
        want_gpu_details: get_bool(o, "want_gpu_details").unwrap_or(false),
    })
}

#[interface(name = "io.github.ali_kenjo.Deskpulse1")]
impl Iface {
    #[zbus(property(emits_changed_signal = "const"))]
    async fn api_version(&self) -> u32 {
        consts::API_VERSION
    }

    /// Static hardware info; every value is a JSON string.
    async fn get_static_info(&self) -> HashMap<String, OwnedVariant> {
        lock_or_recover(&self.shared.static_info).iter().map(|(k, v)| (k.clone(), ov_str(v))).collect()
    }

    /// For each feature: availability, the reason when missing and a hint. Values are JSON strings.
    async fn get_capabilities(&self) -> HashMap<String, OwnedVariant> {
        let caps = lock_or_recover(&self.shared.caps).clone();
        let mut out = HashMap::new();
        for c in caps["capabilities"].as_array().into_iter().flatten() {
            if let Some(id) = c["id"].as_str() {
                out.insert(id.to_string(), ov_str(&c.to_string()));
            }
        }
        out
    }

    async fn subscribe(&self, options: HashMap<String, OwnedVariant>, #[zbus(header)] hdr: Header<'_>) -> fdo::Result<String> {
        let opts = parse_opts(&options).map_err(fdo::Error::InvalidArgs)?;
        let sender = hdr.sender().map(|s| s.to_string()).unwrap_or_default();
        let (reply, rx) = oneshot::channel();
        self.tx.send(Cmd::Subscribe { sender, opts, reply }).map_err(|_| fdo::Error::Failed("daemon is shutting down".into()))?;
        rx.await.map_err(|_| fdo::Error::Failed("daemon is shutting down".into()))
    }

    async fn update_subscription(&self, id: String, options: HashMap<String, OwnedVariant>) -> fdo::Result<()> {
        let opts = parse_opts(&options).map_err(fdo::Error::InvalidArgs)?;
        self.tx.send(Cmd::Update { id, opts }).map_err(|_| fdo::Error::Failed("daemon is shutting down".into()))
    }

    async fn unsubscribe(&self, id: String) {
        let _ = self.tx.send(Cmd::Unsubscribe { id });
    }

    /// (timestamp in unix ms, value) pairs.
    async fn get_history(&self, metric: String, seconds: u32) -> Vec<(i64, f64)> {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        lock_or_recover(&self.shared.history).get(&metric, seconds.min(86_400), now)
    }

    async fn list_audio_devices(&self) -> Vec<HashMap<String, OwnedVariant>> {
        lock_or_recover(&self.shared.devices)
            .iter()
            .map(|d| {
                let mut m = HashMap::new();
                m.insert("id".to_string(), OwnedVariant::from(d.id));
                m.insert("name".to_string(), ov_str(&d.name));
                m.insert("description".to_string(), ov_str(&d.description));
                m.insert("kind".to_string(), ov_str(d.kind));
                m.insert("state".to_string(), ov_str(d.state));
                m.insert("default".to_string(), OwnedVariant::from(d.is_default));
                m
            })
            .collect()
    }

    async fn media_control(&self, player: String, action: String) -> fdo::Result<()> {
        if self.shared.mock {
            return Ok(());
        }
        let target = if player.is_empty() {
            lock_or_recover(&self.shared.media)["player"].as_str().unwrap_or("").to_string()
        } else {
            player
        };
        let conn = self.conn.clone();
        let call = self.rt.spawn(async move { tokio::time::timeout(std::time::Duration::from_secs(3), crate::media::control(&conn, &target, &action)).await });
        match call.await {
            Ok(Ok(res)) => res.map_err(|e| fdo::Error::Failed(e.to_string())),
            Ok(Err(_)) => Err(fdo::Error::Failed("the media player did not answer".into())),
            Err(e) => Err(fdo::Error::Failed(format!("media control failed: {e}"))),
        }
    }

    /// Current media state as JSON text.
    async fn get_media(&self) -> String {
        lock_or_recover(&self.shared.media).to_string()
    }

    /// Data usage report as JSON text.
    async fn get_usage(&self) -> String {
        if self.shared.mock {
            return json!({
                "available": true,
                "today": { "rx": 1_540_000_000u64, "tx": 230_000_000u64, "interfaces": [{ "iface": "wlo1", "rx": 1_540_000_000u64, "tx": 230_000_000u64 }] },
                "cycle": { "start": "2026-11-01", "rx": 51_800_000_000u64, "tx": 6_450_000_000u64, "interfaces": [{ "iface": "wlo1", "rx": 51_800_000_000u64, "tx": 6_450_000_000u64 }] },
                "last30": [],
            }).to_string();
        }
        let cfg = lock_or_recover(&self.shared.config).clone();
        match lock_or_recover(&self.shared.usage).as_ref() {
            Some(u) => u.report(crate::collect::usage::local_today(), cfg.usage_cycle_day).to_string(),
            None => json!({ "available": false }).to_string(),
        }
    }

    /// scope: "usage"
    async fn reset_usage(&self, scope: String) -> fdo::Result<()> {
        if scope != "usage" {
            return Err(fdo::Error::InvalidArgs("scope must be 'usage'".into()));
        }
        self.tx.send(Cmd::ResetUsage).map_err(|_| fdo::Error::Failed("daemon is shutting down".into()))
    }

    /// Settings pushed by the extension (JSON). Unknown keys are ignored.
    async fn set_config(&self, json_text: String) -> fdo::Result<()> {
        let v: Value = serde_json::from_str(&json_text).map_err(|e| fdo::Error::InvalidArgs(e.to_string()))?;
        lock_or_recover(&self.shared.config).apply(&v);
        let _ = self.tx.send(Cmd::ConfigChanged);
        Ok(())
    }

    /// what: "public_ip" | "caps" | "static"
    async fn refresh(&self, what: String) {
        let _ = self.tx.send(Cmd::Refresh(what));
    }

    /// action: "enable-power-readings" | "disable-power-readings" | "read-memory-details".
    /// Returns JSON {"ok":bool,"message":string}. Never runs unprompted; pkexec asks the user.
    async fn run_privileged_setup(&self, action: String, #[zbus(header)] hdr: Header<'_>) -> fdo::Result<String> {
        let uid = match hdr.sender() {
            Some(s) => {
                let dbus = fdo::DBusProxy::new(&self.conn).await?;
                dbus.get_connection_unix_user(s.clone().into()).await.ok()
            }
            None => None,
        };
        // pkexec is started with tokio::process, which needs a tokio runtime: run it there, not on zbus's executor.
        let res = match self.rt.spawn(async move { crate::privileged::run(&action, uid).await }).await {
            Ok(v) => v,
            Err(e) => json!({ "ok": false, "message": format!("The helper task failed: {e}") }),
        };
        if res["ok"] == true {
            let _ = self.tx.send(Cmd::CapsChanged);
        }
        Ok(res.to_string())
    }

    #[zbus(signal)]
    pub async fn snapshot(emitter: &SignalEmitter<'_>, data: HashMap<String, OwnedVariant>) -> zbus::Result<()>;

    #[zbus(signal)]
    pub async fn spectrum(
        emitter: &SignalEmitter<'_>,
        subscription: String,
        bands: Vec<u8>,
        right: Vec<u8>,
        levels: HashMap<String, OwnedVariant>,
    ) -> zbus::Result<()>;

    #[zbus(signal)]
    pub async fn media_changed(emitter: &SignalEmitter<'_>, data: HashMap<String, OwnedVariant>) -> zbus::Result<()>;

    #[zbus(signal)]
    pub async fn alert(emitter: &SignalEmitter<'_>, data: HashMap<String, OwnedVariant>) -> zbus::Result<()>;

    #[zbus(signal)]
    pub async fn capabilities_changed(emitter: &SignalEmitter<'_>) -> zbus::Result<()>;

    #[zbus(signal)]
    pub async fn audio_devices_changed(emitter: &SignalEmitter<'_>) -> zbus::Result<()>;
}

