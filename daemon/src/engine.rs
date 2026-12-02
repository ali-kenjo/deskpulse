//! The engine: owns the collectors, schedules sampling per subscription, records history,
//! evaluates alerts and fans audio frames out to subscribers. Idle when nobody is subscribed.

use crate::alerts;
use crate::audio::capture::{self, AudioDevice, SourceReq};
use crate::audio::dsp::{self, Frame};
use crate::caps;
use crate::collect::{cpu::Cpu, gpu::Gpus, net::Net, ping, procs::Procs, ram, usage};
use crate::config::Config;
use crate::consts;
use crate::dbus::Iface;
use crate::history::History;
use crate::media::Media;
use crate::mock::Mock;
use crate::net_fetch;
use crate::nm;
use crate::power::{self, PowerState};
use crate::root::Root;
use crate::util::lock_or_recover;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};
use tokio::sync::oneshot;
use zbus::object_server::SignalEmitter;
use zbus::OwnedVariant;
use zbus::Connection;

type SpectrumOut = (String, Vec<u8>, Vec<u8>, HashMap<String, OwnedVariant>);

pub const TOPICS: [&str; 5] = ["cpu", "ram", "gpu", "net", "media"];

/// How long a background D-Bus query to another service (UPower, NetworkManager, media players) may take.
/// These run beside the engine loop, never inside it: the loop also dispatches the audio frames.
const BUS_WAIT: Duration = Duration::from_secs(3);
/// Wait before a failed public-IP lookup is tried again.
const IP_RETRY: Duration = Duration::from_secs(30);
/// Wait before the audio capture is started again after PipeWire went away (doubles up to the maximum).
const AUDIO_RETRY_MIN: Duration = Duration::from_secs(3);
const AUDIO_RETRY_MAX: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, Default)]
pub struct AudioOpts {
    pub source: String,
    pub bands: usize,
    pub fmin: f32,
    pub fmax: f32,
    pub stereo: bool,
    pub fps: u32,
    /// 0 = automatic
    pub gain: f32,
    /// true = send zero-crossing-stabilized time-domain waveform instead of FFT spectrum bands
    pub waveform: bool,
}

#[derive(Clone, Debug, Default)]
pub struct SubOpts {
    pub topics: HashSet<String>,
    pub expanded: HashSet<String>,
    pub interval_ms: u32,
    pub audio: Option<AudioOpts>,
    /// Opt-in lightweight extras for always-visible compact widget sections.
    pub want_procs: bool,
    pub want_latency: bool,
    pub want_gpu_details: bool,
}

pub struct Sub {
    pub id: String,
    pub sender: String,
    pub opts: SubOpts,
    last_audio: Option<Instant>,
    idle_sent: bool,
}

pub enum Cmd {
    Subscribe { sender: String, opts: SubOpts, reply: oneshot::Sender<String> },
    Update { id: String, opts: SubOpts },
    Unsubscribe { id: String },
    SenderGone(String),
    ConfigChanged,
    Refresh(String),
    ResetUsage,
    CapsChanged,
    Latency(Value),
    PublicIp(Option<String>),
    /// Result of a media poll that ran off the engine loop (None = the players did not answer in time).
    MediaPolled(Option<(Value, bool)>),
    /// NetworkManager details for an interface, fetched off the engine loop.
    NetDetails(String, Value),
    /// UPower / power-profiles state, read off the engine loop (None = no answer in time).
    Power(Option<PowerState>),
    Shutdown,
}

pub struct Shared {
    pub static_info: Mutex<HashMap<String, String>>,
    pub caps: Mutex<Value>,
    pub history: Mutex<History>,
    pub devices: Mutex<Vec<AudioDevice>>,
    pub usage: Mutex<Option<usage::UsageStore>>,
    pub media: Mutex<Value>,
    pub config: Mutex<Config>,
    pub mock: bool,
}

pub struct EngineArgs {
    pub root: Root,
    pub mock: bool,
    pub conn: Connection,
    pub system: Option<Connection>,
    pub shared: Arc<Shared>,
    pub cmd_tx: UnboundedSender<Cmd>,
    pub cmd_rx: UnboundedReceiver<Cmd>,
}

pub fn ov_str(s: &str) -> OwnedVariant {
    OwnedVariant::try_from(zbus::Variant::from(s.to_string())).expect("string value")
}
pub fn ov_f64(v: f64) -> OwnedVariant {
    OwnedVariant::try_from(zbus::Variant::from(v)).expect("f64 value")
}
pub fn ov_i64(v: i64) -> OwnedVariant {
    OwnedVariant::try_from(zbus::Variant::from(v)).expect("i64 value")
}

struct Engine {
    a: EngineArgs,
    cpu: Cpu,
    gpus: Gpus,
    net: Net,
    procs: Procs,
    mock: Option<Mock>,
    subs: HashMap<String, Sub>,
    next_id: u64,
    last: HashMap<&'static str, Instant>,
    last_procs: Option<Instant>,
    power: PowerState,
    power_known: bool,
    power_busy: bool,
    last_power: Option<Instant>,
    media: Arc<tokio::sync::Mutex<Media>>,
    media_busy: bool,
    last_media: Option<Instant>,
    alerts: alerts::Engine,
    net_details: Value,
    net_details_iface: Option<String>,
    net_busy: bool,
    last_net_details: Option<Instant>,
    latency: Value,
    latency_busy: bool,
    last_latency: Option<Instant>,
    public_ip: Option<String>,
    ip_sig: String,
    /// (lookup enabled, lookup url) as last applied; a change forces a new lookup.
    ip_cfg: (bool, String),
    ip_busy: bool,
    ip_retry: Option<Instant>,
    last_show_serials: bool,
    audio: Option<capture::Handle>,
    audio_rx: UnboundedReceiver<capture::Event>,
    audio_tx: UnboundedSender<capture::Event>,
    audio_unavailable: bool,
    /// When the capture thread is started again after PipeWire went away, and how long to wait next time.
    audio_retry: Option<Instant>,
    audio_retry_delay: Duration,
    last_flush: Instant,
    last_static_gpu: String,
    last_snapshot_procs: Value,
    /// NVML failure state the capabilities were last computed with.
    nvml_failed_seen: bool,
}

pub async fn run(args: EngineArgs) {
    let root = args.root.clone();
    let (audio_tx, audio_rx) = tokio::sync::mpsc::unbounded_channel();
    let cpu = Cpu::new(&root);
    let threads = Cpu::static_info(&root)["threads"].as_u64().unwrap_or(1) as usize;
    let mut e = Engine {
        cpu,
        gpus: Gpus::new(&root),
        net: Net::new(&root),
        procs: Procs::new(&root, threads),
        mock: args.mock.then(Mock::new),
        subs: HashMap::new(),
        next_id: 1,
        last: HashMap::new(),
        last_procs: None,
        power: PowerState::default(),
        power_known: false,
        power_busy: false,
        last_power: None,
        media: Arc::new(tokio::sync::Mutex::new(Media::default())),
        media_busy: false,
        last_media: None,
        alerts: alerts::Engine::new(),
        net_details: Value::Null,
        net_details_iface: None,
        net_busy: false,
        last_net_details: None,
        latency: Value::Null,
        latency_busy: false,
        last_latency: None,
        public_ip: None,
        ip_sig: String::new(),
        ip_cfg: (false, crate::config::Config::default().public_ip_url),
        ip_busy: false,
        ip_retry: None,
        last_show_serials: false,
        audio: None,
        audio_rx,
        audio_tx,
        audio_unavailable: false,
        audio_retry: None,
        audio_retry_delay: AUDIO_RETRY_MIN,
        last_flush: Instant::now(),
        last_static_gpu: String::new(),
        last_snapshot_procs: Value::Null,
        nvml_failed_seen: false,
        a: args,
    };
    e.init_static().await;
    e.main_loop().await;
}

impl Engine {
    async fn init_static(&mut self) {
        let mut st = HashMap::new();
        if let Some(m) = &self.mock {
            st.insert("cpu".into(), m.static_cpu().to_string());
            st.insert("ram_hardware".into(), m.static_ram().to_string());
            st.insert("gpu".into(), m.static_gpu().to_string());
        } else {
            st.insert("cpu".into(), Cpu::static_info(&self.a.root).to_string());
            st.insert("gpu".into(), self.gpus.static_info().to_string());
            let hw = self.load_memory_hardware();
            st.insert("ram_hardware".into(), hw.to_string());
        }
        st.insert("system".into(), json!({ "kernel": self.a.root.read_trim("/proc/sys/kernel/osrelease"), "api_version": consts::API_VERSION }).to_string());
        *lock_or_recover(&self.a.shared.static_info) = st;
        self.refresh_caps();
    }

    fn load_memory_hardware(&self) -> Value {
        let show = lock_or_recover(&self.a.shared.config).show_serials;
        if let Some(hw) = ram::read_hardware(&self.a.root) {
            return ram::hardware_json(&hw, show);
        }
        // Cached result of an earlier "Read memory details" (dmidecode) run.
        let cache = crate::root::cache_dir().join("dmidecode-memory.txt");
        if let Ok(text) = std::fs::read_to_string(&cache) {
            let hw = ram::parse_dmidecode(&text);
            if !hw.modules.is_empty() {
                return ram::hardware_json(&hw, show);
            }
        }
        json!({ "available": false, "reason": "SMBIOS memory data is not readable by normal users on this machine.", "hint": "Use \"Read memory details\" in Settings → Diagnostics." })
    }

    fn refresh_caps(&mut self) {
        let pw_sock = std::env::var("XDG_RUNTIME_DIR").map(|d| std::path::Path::new(&d).join("pipewire-0").exists()).unwrap_or(false);
        let inputs = caps::CapInputs {
            networkmanager: self.net_details["available"].as_bool().unwrap_or(true),
            upower: self.power.upower_ok || !self.power_known,
            power_profiles: self.power.profiles_ok || !self.power_known,
            pipewire: pw_sock && !self.audio_unavailable,
            usage_db: lock_or_recover(&self.a.shared.usage).is_some(),
            icmp_ok: caps::icmp_allowed(),
            rapl_readable: self.cpu.power_readable(),
            nvml_failed: self.gpus.nvml_unavailable(),
        };
        self.nvml_failed_seen = inputs.nvml_failed;
        *lock_or_recover(&self.a.shared.caps) = caps::compute(&self.a.root, &inputs);
    }

    fn emitter(&self) -> Option<SignalEmitter<'static>> {
        SignalEmitter::new(&self.a.conn, consts::OBJECT_PATH).ok()
    }

    // ------------------------------------------------------------ scheduling

    fn on_battery(&self) -> bool {
        self.power.on_battery
    }

    fn topic_interval(&self, topic: &str) -> Option<Duration> {
        let cfg = lock_or_recover(&self.a.shared.config).clone();
        self.subs
            .values()
            .filter(|s| s.opts.topics.contains(topic))
            .map(|s| cfg.effective_interval_ms(s.opts.interval_ms.max(250), self.on_battery()))
            .min()
            .map(|ms| Duration::from_millis(ms as u64))
    }

    fn any_expanded(&self, topics: &[&str]) -> bool {
        self.subs.values().any(|s| topics.iter().any(|t| s.opts.expanded.contains(*t)))
    }

    fn wants_procs(&self) -> bool {
        self.any_expanded(&["cpu", "ram"]) || self.subs.values().any(|s| s.opts.want_procs)
    }

    fn wants_latency(&self) -> bool {
        self.any_expanded(&["net"]) || self.subs.values().any(|s| s.opts.want_latency)
    }

    fn wants_gpu_details(&self) -> bool {
        self.any_expanded(&["gpu"]) || self.subs.values().any(|s| s.opts.want_gpu_details)
    }

    fn next_wait(&self) -> Option<Duration> {
        if self.subs.is_empty() {
            return None;
        }
        let now = Instant::now();
        let mut best: Option<Duration> = None;
        let mut consider = |d: Duration| best = Some(best.map_or(d, |b| b.min(d)));
        for t in TOPICS {
            if t == "media" {
                continue;
            }
            if let Some(iv) = self.topic_interval(t) {
                let due = self.last.get(t).map_or(now, |l| *l + iv);
                consider(due.saturating_duration_since(now));
            }
        }
        if self.subs.values().any(|s| s.opts.topics.contains("media")) && lock_or_recover(&self.a.shared.config).media_enabled {
            let iv = Duration::from_millis(if self.on_battery() { 2000 } else { 1000 });
            let due = self.last_media.map_or(now, |l| l + iv);
            consider(due.saturating_duration_since(now));
        }
        best
    }

    async fn main_loop(&mut self) {
        let mut mock_audio = tokio::time::interval(Duration::from_millis(16));
        mock_audio.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            let wait = self.next_wait();
            tracing::trace!(?wait, "loop");
            let has_audio = self.subs.values().any(|s| s.opts.audio.is_some());
            let audio_retry_in = self.audio_retry.map(|t| t.saturating_duration_since(Instant::now()));
            tokio::select! {
                _ = tokio::time::sleep(audio_retry_in.unwrap_or(Duration::from_secs(3600))), if audio_retry_in.is_some() => {
                    self.audio_retry = None;
                    self.update_audio();
                }
                cmd = self.a.cmd_rx.recv() => {
                    let Some(cmd) = cmd else { break };
                    if !self.handle(cmd).await { break; }
                }
                ev = self.audio_rx.recv() => {
                    if let Some(ev) = ev { self.handle_audio(ev).await; }
                }
                _ = tokio::time::sleep(wait.unwrap_or(Duration::from_secs(3600))), if wait.is_some() => {
                    self.tick().await;
                }
                _ = mock_audio.tick(), if self.mock.is_some() && has_audio => {
                    self.mock_audio().await;
                }
            }
        }
        if let Some(u) = lock_or_recover(&self.a.shared.usage).as_mut() {
            u.flush();
        }
    }

    // ------------------------------------------------------------ commands

    async fn handle(&mut self, cmd: Cmd) -> bool {
        match cmd {
            Cmd::Subscribe { sender, opts, reply } => {
                let was_idle = self.subs.is_empty();
                let id = format!("s{}", self.next_id);
                self.next_id += 1;
                self.subs.insert(id.clone(), Sub { id: id.clone(), sender, opts, last_audio: None, idle_sent: false });
                if was_idle {
                    self.prime();
                }
                self.update_audio();
                let _ = reply.send(id);
            }
            Cmd::Update { id, opts } => {
                if let Some(s) = self.subs.get_mut(&id) {
                    s.opts = opts;
                }
                self.update_audio();
            }
            Cmd::Unsubscribe { id } => {
                self.subs.remove(&id);
                self.after_unsub();
            }
            Cmd::SenderGone(name) => {
                self.subs.retain(|_, s| s.sender != name);
                self.after_unsub();
            }
            Cmd::ConfigChanged => {
                let cfg = lock_or_recover(&self.a.shared.config).clone();
                self.alerts.configure(&cfg.alerts);
                let ip_cfg = (cfg.public_ip, cfg.public_ip_url.clone());
                if ip_cfg != self.ip_cfg {
                    // Switching the lookup on again or pointing it at another service must ask again,
                    // even when the connection itself did not change.
                    self.ip_cfg = ip_cfg;
                    self.ip_sig.clear();
                    self.ip_retry = None;
                    self.public_ip = None;
                }
                if !cfg.public_ip {
                    self.public_ip = None;
                }
                if cfg.show_serials != self.last_show_serials {
                    self.last_show_serials = cfg.show_serials;
                    if self.mock.is_none() {
                        let hw = self.load_memory_hardware();
                        lock_or_recover(&self.a.shared.static_info).insert("ram_hardware".into(), hw.to_string());
                    }
                }
            }
            Cmd::Refresh(what) => match what.as_str() {
                "public_ip" => self.ip_sig.clear(),
                "caps" => self.refresh_caps(),
                "static" => self.init_static().await,
                _ => {}
            },
            Cmd::ResetUsage => {
                if let Some(u) = lock_or_recover(&self.a.shared.usage).as_mut() {
                    u.reset();
                }
            }
            Cmd::CapsChanged => {
                self.init_static().await;
                if let Some(em) = self.emitter() {
                    let _ = Iface::capabilities_changed(&em).await;
                }
            }
            Cmd::Latency(v) => {
                self.latency_busy = false;
                self.latency = v;
            }
            Cmd::PublicIp(ip) => {
                self.ip_busy = false;
                if !lock_or_recover(&self.a.shared.config).public_ip {
                    self.public_ip = None;
                } else if ip.is_some() {
                    self.public_ip = ip;
                    self.ip_retry = None;
                } else {
                    // The lookup failed (offline, DNS not ready right after connecting): try again later
                    // and keep showing the last known address meanwhile.
                    self.ip_retry = Some(Instant::now() + IP_RETRY);
                }
            }
            Cmd::MediaPolled(res) => {
                self.media_busy = false;
                if let Some((state, changed)) = res {
                    self.apply_media(state, changed).await;
                }
            }
            Cmd::NetDetails(iface, v) => {
                self.net_busy = false;
                let prev_avail = self.net_details["available"].as_bool().unwrap_or(true);
                let new_avail = v["available"].as_bool().unwrap_or(true);
                self.net_details = v;
                self.net_details_iface = Some(iface);
                if prev_avail != new_avail {
                    self.refresh_caps();
                    if let Some(em) = self.emitter() {
                        let _ = Iface::capabilities_changed(&em).await;
                    }
                }
            }
            Cmd::Power(res) => {
                self.power_busy = false;
                if let Some(p) = res {
                    let changed = !self.power_known || p.upower_ok != self.power.upower_ok || p.profiles_ok != self.power.profiles_ok;
                    self.power = p;
                    self.power_known = true;
                    if changed {
                        self.refresh_caps();
                        if let Some(em) = self.emitter() {
                            let _ = Iface::capabilities_changed(&em).await;
                        }
                    }
                }
            }
            Cmd::Shutdown => return false,
        }
        true
    }

    fn after_unsub(&mut self) {
        self.update_audio();
        if self.subs.is_empty() {
            // Idle: release NVML, stop capture, flush usage and forget cadence state.
            self.gpus.release_nvml();
            self.last.clear();
            self.last_procs = None;
            self.last_media = None;
            if let Some(u) = lock_or_recover(&self.a.shared.usage).as_mut() {
                u.flush();
            }
        }
    }

    /// First subscriber after idle: take a baseline so the first delta is short and meaningful.
    fn prime(&mut self) {
        self.refresh_power();
        if self.mock.is_none() {
            let _ = self.cpu.sample(false, self.on_battery(), None);
            let _ = self.net.sample("auto");
        }
        let now = Instant::now();
        for t in TOPICS {
            self.last.insert(t, now - Duration::from_millis(600));
        }
        self.last_media = None;
    }

    /// Ask UPower / power-profiles-daemon in the background: a service that does not answer must never
    /// stall the engine (it also dispatches the audio frames). The answer arrives as `Cmd::Power`.
    fn refresh_power(&mut self) {
        self.last_power = Some(Instant::now());
        if self.power_busy {
            return;
        }
        let Some(sys) = self.a.system.clone() else { return };
        self.power_busy = true;
        let tx = self.a.cmd_tx.clone();
        tokio::spawn(async move {
            let p = tokio::time::timeout(BUS_WAIT, power::read(&sys)).await.ok();
            let _ = tx.send(Cmd::Power(p));
        });
    }

    // ------------------------------------------------------------ audio

    fn update_audio(&mut self) {
        if self.mock.is_some() {
            return;
        }
        let mut wanted: Vec<SourceReq> = Vec::new();
        for s in self.subs.values() {
            if let Some(a) = &s.opts.audio {
                let key = if a.source.is_empty() { "default".to_string() } else { a.source.clone() };
                match wanted.iter_mut().find(|w| w.key == key) {
                    Some(w) => w.stereo |= a.stereo,
                    None => wanted.push(SourceReq { key, stereo: a.stereo }),
                }
            }
        }
        if wanted.is_empty() {
            self.audio = None; // tells the PipeWire thread to disconnect and end (without waiting for it here)
            self.audio_retry = None;
            return;
        }
        if self.audio.is_none() {
            self.audio_retry = None;
            self.audio = capture::spawn(self.audio_tx.clone());
            if self.audio.is_none() {
                // Handled like PipeWire going away: reported, and tried again with a growing delay.
                let _ = self.audio_tx.send(capture::Event::Unavailable("the capture thread could not be started".into()));
                return;
            }
        }
        if let Some(h) = &self.audio {
            h.set(wanted);
        }
    }

    /// Capture works again after it had been reported unavailable.
    async fn audio_is_back(&mut self) {
        self.audio_retry_delay = AUDIO_RETRY_MIN;
        if self.audio_unavailable {
            self.audio_unavailable = false;
            self.refresh_caps();
            if let Some(em) = self.emitter() {
                let _ = Iface::capabilities_changed(&em).await;
            }
        }
    }

    async fn handle_audio(&mut self, ev: capture::Event) {
        match ev {
            capture::Event::Frame(key, frame) => {
                if self.audio_unavailable {
                    self.audio_is_back().await;
                }
                self.dispatch_frame(&key, &frame, false).await
            }
            capture::Event::Active(key, false) => {
                let zero = Frame {
                    bands: [0.0; dsp::BANDS],
                    left: Some([0.0; dsp::BANDS]),
                    right: Some([0.0; dsp::BANDS]),
                    waveform: [0.0; dsp::WAVEFORM_LEN],
                    waveform_left: Some([0.0; dsp::WAVEFORM_LEN]),
                    waveform_right: Some([0.0; dsp::WAVEFORM_LEN]),
                    levels: Default::default(),
                    auto_gain: 1.0,
                    wave_gain: 1.0,
                    silent: true,
                };
                self.dispatch_frame(&key, &zero, true).await;
            }
            capture::Event::Active(_, true) => {}
            capture::Event::Devices(list) => {
                if self.audio_unavailable {
                    self.audio_is_back().await;
                }
                *lock_or_recover(&self.a.shared.devices) = list;
                if let Some(em) = self.emitter() {
                    let _ = Iface::audio_devices_changed(&em).await;
                }
            }
            capture::Event::Unavailable(_) => {
                self.audio_unavailable = true;
                self.audio = None;
                // PipeWire may only be restarting: try again, slowly, as long as someone wants the sound.
                self.audio_retry = Some(Instant::now() + self.audio_retry_delay);
                self.audio_retry_delay = (self.audio_retry_delay * 2).min(AUDIO_RETRY_MAX);
                self.refresh_caps();
                if let Some(em) = self.emitter() {
                    let _ = Iface::capabilities_changed(&em).await;
                }
            }
        }
    }

    async fn mock_audio(&mut self) {
        let want_stereo = self.subs.values().any(|s| s.opts.audio.as_ref().is_some_and(|a| a.stereo));
        let frame = self.mock.as_ref().map(|m| m.frame(want_stereo));
        if let Some(f) = frame {
            self.dispatch_frame("*", &f, false).await;
        }
    }

    async fn dispatch_frame(&mut self, key: &str, frame: &Frame, idle: bool) {
        let Some(em) = self.emitter() else { return };
        let now = Instant::now();
        let mut out: Vec<SpectrumOut> = Vec::new();
        for s in self.subs.values_mut() {
            let Some(a) = &s.opts.audio else { continue };
            let skey = if a.source.is_empty() { "default" } else { a.source.as_str() };
            if key != "*" && skey != key {
                continue;
            }
            if idle {
                if s.idle_sent {
                    continue;
                }
                s.idle_sent = true;
            } else {
                s.idle_sent = false;
                let gap = Duration::from_secs_f64(1.0 / a.fps.clamp(10, 60) as f64);
                if let Some(l) = s.last_audio
                    && now.duration_since(l) < gap.mul_f64(0.85) {
                        continue;
                    }
                s.last_audio = Some(now);
            }
            let gain = if a.gain > 0.0 {
                a.gain
            } else if a.waveform {
                frame.wave_gain
            } else {
                frame.auto_gain
            };
            let (main, right) = if a.waveform {
                if a.stereo {
                    let l = frame.waveform_left.as_ref().unwrap_or(&frame.waveform);
                    let r = frame.waveform_right.as_ref().unwrap_or(&frame.waveform);
                    (dsp::quantize_waveform(l, a.bands, gain), dsp::quantize_waveform(r, a.bands, gain))
                } else {
                    (dsp::quantize_waveform(&frame.waveform, a.bands, gain), Vec::new())
                }
            } else if a.stereo {
                let l = frame.left.as_ref().unwrap_or(&frame.bands);
                let r = frame.right.as_ref().unwrap_or(&frame.bands);
                (dsp::resample(l, a.bands, a.fmin, a.fmax, gain), dsp::resample(r, a.bands, a.fmin, a.fmax, gain))
            } else {
                (dsp::resample(&frame.bands, a.bands, a.fmin, a.fmax, gain), Vec::new())
            };
            let lv = &frame.levels;
            let spec_gain = if a.gain > 0.0 { a.gain } else { frame.auto_gain };
            let g = |v: f32| ov_f64(((v * spec_gain).clamp(0.0, 1.0)) as f64);
            let mut levels: HashMap<String, OwnedVariant> = HashMap::new();
            levels.insert("bass".into(), g(lv.bass));
            levels.insert("lowMid".into(), g(lv.low_mid));
            levels.insert("highMid".into(), g(lv.high_mid));
            levels.insert("treble".into(), g(lv.treble));
            levels.insert("rms".into(), ov_f64(lv.rms as f64));
            levels.insert("peak".into(), ov_f64(lv.peak as f64));
            levels.insert("beat".into(), ov_f64(lv.beat as f64));
            levels.insert("silent".into(), ov_f64(if frame.silent { 1.0 } else { 0.0 }));
            levels.insert("idle".into(), ov_f64(if idle { 1.0 } else { 0.0 }));
            levels.insert("mode".into(), ov_f64(if a.waveform { 1.0 } else { 0.0 }));
            out.push((s.id.clone(), main, right, levels));
        }
        for (id, b, r, l) in out {
            let _ = Iface::spectrum(&em, id, b, r, l).await;
        }
    }

    // ------------------------------------------------------------ the tick

    async fn tick(&mut self) {
        tracing::debug!("tick");
        let now = Instant::now();
        let mut snap: HashMap<String, OwnedVariant> = HashMap::new();
        let mut inputs = alerts::Inputs {
            sampled: alerts::SampledTopics { cpu: false, ram: false, gpu: false, net: false },
            ..Default::default()
        };
        let mut vals: HashMap<&str, Value> = HashMap::new();

        if self.last_power.is_none_or(|l| l.elapsed() > Duration::from_secs(5)) {
            self.refresh_power();
        }
        let due = |this: &Engine, t: &'static str| -> bool {
            match (this.topic_interval(t), this.last.get(t)) {
                (Some(iv), Some(l)) => now.duration_since(*l) + Duration::from_millis(30) >= iv,
                (Some(_), None) => true,
                _ => false,
            }
        };

        let t_cpu = Instant::now();
        if due(self, "cpu") {
            inputs.sampled.cpu = true;
            let expanded = self.any_expanded(&["cpu"]);
            let v = match &self.mock {
                Some(m) => m.cpu(expanded),
                None => self.cpu.sample(expanded, self.power.on_battery, self.power.profile.as_deref()),
            };
            inputs.cpu_temp = v["temp_package"].as_f64();
            inputs.cpu_temp_default = v["temp_crit"].as_f64().or(v["temp_max"].as_f64());
            inputs.cpu_usage = v["usage"].as_f64();
            vals.insert("cpu", v);
            self.last.insert("cpu", now);
        }
        let t_ram = Instant::now();
        if due(self, "ram") {
            inputs.sampled.ram = true;
            let v = match &self.mock {
                Some(m) => m.ram(),
                None => ram::sample(&self.a.root, self.any_expanded(&["ram"])),
            };
            inputs.ram_pct = v["used_pct"].as_f64();
            inputs.swap_pct = if v["swap_total"].as_u64().unwrap_or(0) > 0 { v["swap_pct"].as_f64() } else { None };
            vals.insert("ram", v);
            self.last.insert("ram", now);
        }
        let t_gpu = Instant::now();
        if due(self, "gpu") {
            inputs.sampled.gpu = true;
            let procs = self.any_expanded(&["gpu"]);
            let details = self.wants_gpu_details();
            let v = match &self.mock {
                Some(m) => m.gpu(procs),
                None => self.gpus.sample_with(procs, details),
            };
            // Highest temperature among awake GPUs.
            let mut tmax: Option<f64> = None;
            let mut tlim: Option<f64> = None;
            for g in v["gpus"].as_array().into_iter().flatten() {
                if let Some(t) = g["temp"].as_f64()
                    && tmax.is_none_or(|m| t > m) {
                        tmax = Some(t);
                        tlim = g["temp_slowdown"].as_f64().or(g["temp_shutdown"].as_f64());
                    }
            }
            inputs.gpu_temp = tmax;
            inputs.gpu_temp_default = tlim;
            if self.mock.is_none() {
                let s = self.gpus.static_info().to_string();
                if s != self.last_static_gpu {
                    self.last_static_gpu = s.clone();
                    lock_or_recover(&self.a.shared.static_info).insert("gpu".into(), s);
                }
                // NVML failed or came back (it is tried again after a failure): update the capability report.
                if self.gpus.nvml_unavailable() != self.nvml_failed_seen {
                    self.nvml_failed_seen = self.gpus.nvml_unavailable();
                    self.refresh_caps();
                    if let Some(em) = self.emitter() {
                        let _ = Iface::capabilities_changed(&em).await;
                    }
                }
            }
            vals.insert("gpu", v);
            self.last.insert("gpu", now);
        }
        let t_net = Instant::now();
        if due(self, "net") {
            inputs.sampled.net = true;
            let cfg = lock_or_recover(&self.a.shared.config).clone();
            let mut v = match &self.mock {
                Some(m) => m.net(),
                None => self.net.sample(&cfg.net_iface),
            };
            inputs.net_connected = Some(v["connected"].as_bool().unwrap_or(false));
            if self.mock.is_none() {
                self.record_usage(&cfg);
                self.refresh_net_extras(&mut v, &cfg);
            }
            vals.insert("net", v);
            self.last.insert("net", now);
        }

        tracing::debug!(
            cpu_us = t_ram.duration_since(t_cpu).as_micros() as u64,
            ram_us = t_gpu.duration_since(t_ram).as_micros() as u64,
            gpu_us = t_net.duration_since(t_gpu).as_micros() as u64,
            net_us = t_net.elapsed().as_micros() as u64,
            "tick cost"
        );

        // Process lists while expanded (≥ 2 s) or when an always-visible widget section opted in (≥ 3 s).
        let proc_gap = if self.any_expanded(&["cpu", "ram"]) { Duration::from_millis(2000) } else { Duration::from_millis(3000) };
        if self.wants_procs() && self.last_procs.is_none_or(|l| l.elapsed() >= proc_gap) {
            let p = match &self.mock {
                Some(m) => m.procs(),
                None => self.procs.sample(5),
            };
            self.last_snapshot_procs = p.clone();
            self.last_procs = Some(now);
            vals.insert("procs", p);
        }

        if !vals.is_empty() {
            let ts_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
            self.record_history(&vals, ts_ms);
            snap.insert("ts".into(), ov_i64(ts_ms));
            for (k, v) in &vals {
                snap.insert((*k).to_string(), ov_str(&v.to_string()));
            }
            snap.insert("on_battery".into(), ov_str(&self.power.on_battery.to_string()));
            if let Some(em) = self.emitter() {
                let _ = Iface::snapshot(&em, snap).await;
            }
            let alerts_now = self.alerts.feed(&inputs, monotonic_secs());
            if let Some(em) = self.emitter() {
                for a in alerts_now {
                    let mut m: HashMap<String, OwnedVariant> = HashMap::new();
                    m.insert("rule".into(), ov_str(&a.rule));
                    m.insert("title".into(), ov_str(&a.title));
                    m.insert("body".into(), ov_str(&a.body));
                    m.insert("severity".into(), ov_str(a.severity));
                    m.insert("value".into(), ov_f64(a.value));
                    m.insert("threshold".into(), ov_f64(a.threshold));
                    let _ = Iface::alert(&em, m).await;
                }
            }
        }

        self.tick_media().await;

        if self.last_flush.elapsed() > Duration::from_secs(20) {
            self.last_flush = Instant::now();
            if let Some(u) = lock_or_recover(&self.a.shared.usage).as_mut() {
                u.flush();
            }
        }
    }

    fn record_usage(&mut self, cfg: &Config) {
        if !cfg.usage_enabled {
            return;
        }
        let today = usage::local_today();
        let counters = self.net.counters();
        if let Some(u) = lock_or_recover(&self.a.shared.usage).as_mut() {
            for (name, c) in counters {
                u.record(&name, c.rx, c.tx, today);
            }
        }
    }

    fn refresh_net_extras(&mut self, v: &mut Value, cfg: &Config) {
        let primary = v["primary"].as_str().map(String::from);
        let expanded = self.any_expanded(&["net"]);
        let want_latency = self.wants_latency();
        // NetworkManager is asked in the background; the answer arrives as `Cmd::NetDetails`.
        if let (Some(p), Some(sys)) = (&primary, self.a.system.clone())
            && !self.net_busy
            && (self.last_net_details.is_none_or(|l| l.elapsed() > Duration::from_secs(4)) || self.net_details_iface.as_ref() != Some(p))
        {
            self.last_net_details = Some(Instant::now());
            self.net_busy = true;
            let (tx, iface) = (self.a.cmd_tx.clone(), p.clone());
            tokio::spawn(async move {
                let d = tokio::time::timeout(BUS_WAIT, nm::details(&sys, &iface)).await.unwrap_or_else(|_| {
                    json!({ "available": false, "reason": "NetworkManager did not answer in time", "hint": "Details return once NetworkManager responds again." })
                });
                let _ = tx.send(Cmd::NetDetails(iface, d));
            });
        }
        // Details of another interface (the connection just changed) are not shown.
        let mut details = if self.net_details_iface.is_some() && self.net_details_iface == primary { self.net_details.clone() } else { Value::Null };
        if details.is_null() || details["available"] == false {
            // Without NetworkManager fall back to sysfs/getifaddrs for the basics.
            if let Some(p) = &primary {
                let (v4, v6) = crate::collect::net::addresses(p);
                // Not asked yet (answer pending) is not the same as unavailable.
                details = json!({ "available": details["available"].as_bool().unwrap_or(self.a.system.is_some()), "reason": details["reason"], "hint": details["hint"], "iface": p, "ipv4": v4, "ipv6": v6, "gateway": v["gateway"] });
            }
        }
        // Privacy-sensitive fields are always sent; the extension hides them in privacy mode.
        if let (Some(p), Some(o)) = (&primary, details.as_object_mut())
            && o.get("mac").is_none_or(|m| m.is_null()) {
                o.insert("mac".into(), json!(self.net.mac(p)));
            }
        v["details"] = details;

        // Latency probes run on a blocking thread; the result arrives as a command.
        let latency_gap = if expanded { Duration::from_secs(5) } else { Duration::from_secs(10) };
        if want_latency && !self.latency_busy && self.last_latency.is_none_or(|l| l.elapsed() > latency_gap) {
            self.last_latency = Some(Instant::now());
            self.latency_busy = true;
            let gw = v["gateway"].as_str().map(String::from);
            let host = cfg.ping_host.clone();
            let tx = self.a.cmd_tx.clone();
            tokio::task::spawn_blocking(move || {
                let t = Duration::from_millis(900);
                let g = gw.as_deref().and_then(|g| ping::probe(g, t));
                let h = ping::probe(&host, t);
                let method = g.map(|x| x.1).or(h.map(|x| x.1));
                let _ = tx.send(Cmd::Latency(json!({ "gateway_ms": g.map(|x| x.0), "host_ms": h.map(|x| x.0), "host": host, "method": method })));
            });
        }
        v["latency"] = self.latency.clone();

        // Public IP: only when opted in; asked again when the connection or the lookup setting changes,
        // on request, and some time after a failed lookup.
        if cfg.public_ip {
            let sig = format!("{}|{}", primary.clone().unwrap_or_default(), v["gateway"].as_str().unwrap_or(""));
            let retry_due = self.ip_retry.is_some_and(|t| Instant::now() >= t);
            if !self.ip_busy && primary.is_some() && (sig != self.ip_sig || retry_due) {
                self.ip_sig = sig;
                self.ip_retry = None;
                self.ip_busy = true;
                let url = cfg.public_ip_url.clone();
                let tx = self.a.cmd_tx.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = tx.send(Cmd::PublicIp(net_fetch::public_ip(&url)));
                });
            }
        }
        v["public_ip"] = json!(self.public_ip);
    }

    async fn tick_media(&mut self) {
        let enabled = lock_or_recover(&self.a.shared.config).media_enabled;
        if !enabled || !self.subs.values().any(|s| s.opts.topics.contains("media")) {
            return;
        }
        let iv = Duration::from_millis(if self.on_battery() { 2000 } else { 1000 });
        if self.last_media.is_some_and(|l| l.elapsed() < iv.mul_f64(0.9)) {
            return;
        }
        self.last_media = Some(Instant::now());
        if let Some(m) = &self.mock {
            let (state, changed) = (m.media(), self.last_media_changed_mock());
            self.apply_media(state, changed).await;
            return;
        }
        // Players are other people's processes: one that is frozen must not stall the engine, which also
        // sends the audio frames. The poll runs beside the loop and its result comes back as a command.
        if self.media_busy {
            return;
        }
        self.media_busy = true;
        let fetch = lock_or_recover(&self.a.shared.config).fetch_remote_art;
        let (media, conn, tx) = (self.media.clone(), self.a.conn.clone(), self.a.cmd_tx.clone());
        tokio::spawn(async move {
            let res = tokio::time::timeout(BUS_WAIT * 2, async { media.lock().await.poll(&conn, fetch).await }).await.ok();
            let _ = tx.send(Cmd::MediaPolled(res));
        });
    }

    async fn apply_media(&mut self, state: Value, changed: bool) {
        *lock_or_recover(&self.a.shared.media) = state.clone();
        if changed
            && let Some(em) = self.emitter() {
                let mut m: HashMap<String, OwnedVariant> = HashMap::new();
                m.insert("state".into(), ov_str(&state.to_string()));
                let _ = Iface::media_changed(&em, m).await;
            }
    }

    fn last_media_changed_mock(&self) -> bool {
        lock_or_recover(&self.a.shared.media).is_null()
    }

    fn record_history(&mut self, vals: &HashMap<&str, Value>, ts: i64) {
        let mut h = lock_or_recover(&self.a.shared.history);
        if let Some(c) = vals.get("cpu") {
            for (k, name) in [("usage", "cpu.usage"), ("temp_package", "cpu.temp"), ("avg_mhz", "cpu.freq"), ("power_w", "cpu.power")] {
                if let Some(x) = c[k].as_f64() {
                    h.push(name, ts, x);
                }
            }
        }
        if let Some(r) = vals.get("ram") {
            if let Some(x) = r["used_pct"].as_f64() {
                h.push("ram.used_pct", ts, x);
            }
            if r["swap_total"].as_u64().unwrap_or(0) > 0
                && let Some(x) = r["swap_pct"].as_f64() {
                    h.push("ram.swap_pct", ts, x);
                }
        }
        if let Some(g) = vals.get("gpu") {
            for gpu in g["gpus"].as_array().into_iter().flatten() {
                let id = gpu["id"].as_str().unwrap_or("gpu");
                if gpu["state"] != "active" {
                    continue;
                }
                if let Some(x) = gpu["util"].as_f64() {
                    h.push(&format!("gpu.{id}.util"), ts, x);
                }
                if let Some(x) = gpu["temp"].as_f64() {
                    h.push(&format!("gpu.{id}.temp"), ts, x);
                }
                if let (Some(u), Some(t)) = (gpu["vram_used"].as_f64(), gpu["vram_total"].as_f64())
                    && t > 0.0 {
                        h.push(&format!("gpu.{id}.vram"), ts, 100.0 * u / t);
                    }
            }
        }
        if let Some(n) = vals.get("net") {
            if let Some(x) = n["rx_bps"].as_f64() {
                h.push("net.rx", ts, x);
            }
            if let Some(x) = n["tx_bps"].as_f64() {
                h.push("net.tx", ts, x);
            }
        }
    }
}

fn monotonic_secs() -> f64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) };
    ts.tv_sec as f64 + ts.tv_nsec as f64 / 1e9
}
