//! PipeWire capture. One stream per distinct audio source, shared by every widget.
//!
//! Battery rules: output monitoring uses *passive* links and only runs while the sink is
//! playing; after ~2 s of silence the stream is dropped so the sink and the hardware can idle,
//! and a short probe checks again while the sink still reports `running`.

use super::dsp::{Analyzer, Frame};
use pipewire as pw;
use pw::metadata::Metadata;
use pw::node::{Node, NodeState};
use pw::properties::properties;
use pw::proxy::{Listener, ProxyT};
use pw::spa;
use pw::types::ObjectType;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc::UnboundedSender;

#[derive(Clone, Debug, PartialEq)]
pub struct SourceReq {
    /// "default" (default output monitor), "sink:<node.name>", "input:default", "input:<node.name>".
    pub key: String,
    pub stereo: bool,
}

pub enum Cmd {
    Set(Vec<SourceReq>),
    Quit,
}

#[derive(Clone, Debug)]
pub struct AudioDevice {
    pub id: u32,
    pub name: String,
    pub description: String,
    pub kind: &'static str, // "sink" | "source"
    pub state: &'static str,
    pub is_default: bool,
}

pub enum Event {
    Frame(String, Box<Frame>),
    /// A source started or stopped delivering (true = capturing).
    Active(String, bool),
    Devices(Vec<AudioDevice>),
    Unavailable(String),
}

pub struct Handle {
    tx: pw::channel::Sender<Cmd>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl Handle {
    pub fn set(&self, reqs: Vec<SourceReq>) {
        let _ = self.tx.send(Cmd::Set(reqs));
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Quit);
        // Never wait for the PipeWire thread here: the handle is dropped on the engine loop, which also answers
        // Subscribe and sends every reading. A capture thread that can no longer be woken (seen when the process
        // had run out of file descriptors) froze the whole daemon: no readings, Subscribe timed out, SIGTERM was
        // ignored. A helper thread waits for it instead.
        if let Some(j) = self.join.take() {
            let _ = std::thread::Builder::new().name("deskpulse-pw-end".into()).spawn(move || {
                let _ = j.join();
            });
        }
    }
}

/// Start the capture thread. `None` when the process cannot start it right now (no file descriptor left for
/// the command pipe, no thread): the caller tries again later instead of the whole daemon going down.
pub fn spawn(events: UnboundedSender<Event>) -> Option<Handle> {
    // pipewire-rs unwraps the result of pipe(2) in `channel()`.
    let Ok((tx, rx)) = std::panic::catch_unwind(pw::channel::channel::<Cmd>) else {
        tracing::warn!("could not create the PipeWire command channel");
        return None;
    };
    let join = std::thread::Builder::new()
        .name("deskpulse-pw".into())
        .spawn(move || match run(rx, events.clone()) {
            Ok(false) => {}
            Ok(true) => {
                tracing::warn!("PipeWire went away; capture restarts when it is back");
                let _ = events.send(Event::Unavailable("PipeWire went away".into()));
            }
            Err(e) => {
                tracing::warn!("PipeWire thread ended: {e}");
                let _ = events.send(Event::Unavailable(format!("{e}")));
            }
        });
    match join {
        Ok(j) => Some(Handle { tx, join: Some(j) }),
        Err(e) => {
            tracing::warn!("could not start the PipeWire thread: {e}");
            None
        }
    }
}

type ProxyMap = Rc<RefCell<HashMap<u32, (Box<dyn ProxyT>, Box<dyn Listener>)>>>;

#[derive(Clone)]
struct NodeRec {
    name: String,
    description: String,
    kind: &'static str,
    state: &'static str,
}

#[derive(Default)]
struct Shared {
    nodes: HashMap<u32, NodeRec>,
    default_sink: Option<String>,
    default_source: Option<String>,
    desired: Vec<SourceReq>,
    dirty_devices: bool,
}

struct StreamData {
    key: String,
    rate: f32,
    channels: usize,
    analyzer: Option<Analyzer>,
    samples_buf: Vec<f32>,
    stereo: Rc<Cell<bool>>,
    last_emit: Instant,
    silent_since: Rc<Cell<Option<Instant>>>,
    sounded: Rc<Cell<bool>>,
    /// When the last buffer arrived (silent or not): a stream that stops delivering is restarted.
    last_buffer: Rc<Cell<Instant>>,
    tx: UnboundedSender<Event>,
}

struct Active {
    stream: pw::stream::StreamRc,
    _listener: pw::stream::StreamListener<StreamData>,
    stereo: Rc<Cell<bool>>,
    silent_since: Rc<Cell<Option<Instant>>>,
    sounded: Rc<Cell<bool>>,
    last_buffer: Rc<Cell<Instant>>,
    /// Set when PipeWire reports the stream as failed or disconnected.
    dead: Rc<Cell<bool>>,
    started: Instant,
    probe: bool,
    monitor: bool,
    /// Sink name this stream was attached to when `key == "default"` (for instant switch on default-sink change).
    bound_sink: Option<String>,
    idle_since: Cell<Option<Instant>>,
}

fn state_str(s: &NodeState) -> &'static str {
    match s {
        NodeState::Error(_) => "error",
        NodeState::Creating => "creating",
        NodeState::Suspended => "suspended",
        NodeState::Idle => "idle",
        NodeState::Running => "running",
    }
}

/// Runs the PipeWire loop until told to quit (`Ok(false)`) or until the PipeWire server went away (`Ok(true)`).
fn run(rx: pw::channel::Receiver<Cmd>, events: UnboundedSender<Event>) -> Result<bool, pw::Error> {
    pw::init();
    let mainloop = pw::main_loop::MainLoopRc::new(None)?;
    let context = pw::context::ContextRc::new(&mainloop, None)?;
    let core = context.connect_rc(None)?;
    // The server restarting (or crashing) must not leave this thread running on a dead connection.
    let lost = Rc::new(Cell::new(false));
    let (lost_cb, ml_cb) = (lost.clone(), mainloop.downgrade());
    let _core_listener = core
        .add_listener_local()
        .error(move |id, _seq, res, msg| {
            if id == 0 && res == -libc::EPIPE {
                tracing::warn!("PipeWire connection lost: {msg}");
                lost_cb.set(true);
                if let Some(m) = ml_cb.upgrade() {
                    m.quit();
                }
            }
        })
        .register();
    let registry = core.get_registry_rc()?;
    let registry_weak = registry.downgrade();

    let shared = Rc::new(RefCell::new(Shared::default()));
    let proxies: ProxyMap = Rc::new(RefCell::new(HashMap::new()));

    let sh = shared.clone();
    let px = proxies.clone();
    let sh_rm = shared.clone();
    let px_rm = proxies.clone();
    let _reg_listener = registry
        .add_listener_local()
        .global(move |obj| {
            let Some(registry) = registry_weak.upgrade() else { return };
            let props = obj.props;
            match obj.type_ {
                ObjectType::Node => {
                    let class = props.and_then(|p| p.get("media.class")).unwrap_or("");
                    let kind = if class.starts_with("Audio/Sink") {
                        "sink"
                    } else if class.starts_with("Audio/Source") {
                        "source"
                    } else {
                        return;
                    };
                    let id = obj.id;
                    let name = props.and_then(|p| p.get("node.name")).unwrap_or("").to_string();
                    let desc = props.and_then(|p| p.get("node.description").or_else(|| p.get("node.nick"))).unwrap_or(&name).to_string();
                    sh.borrow_mut().nodes.insert(id, NodeRec { name, description: desc, kind, state: "creating" });
                    sh.borrow_mut().dirty_devices = true;
                    let node: Node = match registry.bind(obj) {
                        Ok(n) => n,
                        Err(_) => return,
                    };
                    let sh2 = sh.clone();
                    let listener = node
                        .add_listener_local()
                        .info(move |info| {
                            let mut s = sh2.borrow_mut();
                            if let Some(rec) = s.nodes.get_mut(&info.id()) {
                                let st = state_str(&info.state());
                                if rec.state != st {
                                    rec.state = st;
                                }
                                if let Some(p) = info.props()
                                    && let Some(d) = p.get("node.description") {
                                        rec.description = d.to_string();
                                    }
                            }
                            s.dirty_devices = true;
                        })
                        .register();
                    px.borrow_mut().insert(id, (Box::new(node), Box::new(listener)));
                }
                ObjectType::Metadata => {
                    if props.and_then(|p| p.get("metadata.name")) != Some("default") {
                        return;
                    }
                    let md: Metadata = match registry.bind(obj) {
                        Ok(m) => m,
                        Err(_) => return,
                    };
                    let sh2 = sh.clone();
                    let listener = md
                        .add_listener_local()
                        .property(move |_subject, key, _type, value| {
                            let name = value.and_then(|v| serde_json::from_str::<serde_json::Value>(v).ok()).and_then(|j| j["name"].as_str().map(String::from));
                            let mut s = sh2.borrow_mut();
                            match key {
                                Some("default.audio.sink") => s.default_sink = name,
                                Some("default.audio.source") => s.default_source = name,
                                _ => return 0,
                            }
                            s.dirty_devices = true;
                            0
                        })
                        .register();
                    px.borrow_mut().insert(obj.id, (Box::new(md), Box::new(listener)));
                }
                _ => {}
            }
        })
        .global_remove(move |id| {
            px_rm.borrow_mut().remove(&id);
            let mut s = sh_rm.borrow_mut();
            if s.nodes.remove(&id).is_some() {
                s.dirty_devices = true;
            }
        })
        .register();

    // Commands from the daemon.
    let sh_cmd = shared.clone();
    let ml_weak = mainloop.downgrade();
    let _rx = rx.attach(mainloop.loop_(), move |cmd| match cmd {
        Cmd::Set(reqs) => sh_cmd.borrow_mut().desired = reqs,
        Cmd::Quit => {
            if let Some(m) = ml_weak.upgrade() {
                m.quit();
            }
        }
    });

    // Reconcile timer: start/stop streams based on sink state and silence.
    let active: Rc<RefCell<HashMap<String, Active>>> = Rc::new(RefCell::new(HashMap::new()));
    let cooldown: Rc<RefCell<HashMap<String, Instant>>> = Rc::new(RefCell::new(HashMap::new()));
    let failures: RefCell<HashMap<String, u32>> = RefCell::new(HashMap::new());
    let core_t = core.clone();
    let sh_t = shared.clone();
    let ev_t = events.clone();
    let timer = mainloop.loop_().add_timer(move |_| {
        reconcile(&core_t, &sh_t, &active, &cooldown, &failures, &ev_t);
    });
    timer.update_timer(Some(Duration::from_millis(200)), Some(Duration::from_millis(250)));

    mainloop.run();
    Ok(lost.get())
}

/// Is the sink behind a monitor key ("default" or "sink:<name>") currently running?
fn monitor_running(s: &Shared, key: &str) -> bool {
    match key.strip_prefix("sink:") {
        Some(n) => node_running(s, "sink", Some(n)),
        None => match &s.default_sink {
            Some(n) => node_running(s, "sink", Some(n)),
            None => node_running(s, "sink", None),
        },
    }
}

fn node_running(s: &Shared, kind: &str, name: Option<&str>) -> bool {
    match name {
        Some(n) => s.nodes.values().any(|r| r.kind == kind && r.name == n && r.state == "running"),
        None => s.nodes.values().any(|r| r.kind == kind && r.state == "running"),
    }
}

/// Wait before a stream that could not be started is tried again: 2 s, doubling up to 30 s.
pub fn start_retry_delay(failures: u32) -> Duration {
    Duration::from_secs((1u64 << failures.clamp(1, 5)).min(30))
}

fn reconcile(
    core: &pw::core::CoreRc,
    shared: &Rc<RefCell<Shared>>,
    active: &Rc<RefCell<HashMap<String, Active>>>,
    cooldown: &Rc<RefCell<HashMap<String, Instant>>>,
    failures: &RefCell<HashMap<String, u32>>,
    events: &UnboundedSender<Event>,
) {
    let now = Instant::now();
    // Publish device list changes.
    {
        let mut s = shared.borrow_mut();
        if s.dirty_devices {
            s.dirty_devices = false;
            let mut v: Vec<AudioDevice> = s
                .nodes
                .iter()
                .map(|(id, r)| AudioDevice {
                    id: *id,
                    name: r.name.clone(),
                    description: r.description.clone(),
                    kind: r.kind,
                    state: r.state,
                    is_default: (r.kind == "sink" && s.default_sink.as_deref() == Some(&r.name))
                        || (r.kind == "source" && s.default_source.as_deref() == Some(&r.name)),
                })
                .collect();
            v.sort_by(|a, b| a.kind.cmp(b.kind).then(a.description.cmp(&b.description)));
            let _ = events.send(Event::Devices(v));
        }
    }
    let (desired, snapshot) = {
        let s = shared.borrow();
        (s.desired.clone(), (s.default_sink.clone(), s.default_source.clone()))
    };

    // Stop streams nobody wants, or that have been silent for 2 s (probes: 0.35 s).
    let mut to_stop: Vec<String> = Vec::new();
    for (key, a) in active.borrow().iter() {
        let wanted = desired.iter().find(|d| &d.key == key);
        match wanted {
            None => to_stop.push(key.clone()),
            Some(d) => {
                a.stereo.set(d.stereo);
                // If the user switched default output (e.g. speakers → headphones), reconnect immediately.
                if key == "default" && snapshot.0.is_some() && a.bound_sink != snapshot.0 {
                    tracing::debug!("capture default: default sink changed, reconnecting");
                    to_stop.push(key.clone());
                    cooldown.borrow_mut().remove(key);
                    continue;
                }
                // A stream that PipeWire reports as failed, or that stopped delivering buffers although it
                // should be receiving them (its sink moved, a Bluetooth device dropped out and came back),
                // is dropped and started again like one whose sink vanished. Nothing waits for it forever.
                let quiet = a.started.elapsed().as_secs_f64() > 3.0 && a.last_buffer.get().elapsed().as_secs_f64() > 2.5;
                if a.dead.get() || (quiet && (!a.monitor || monitor_running(&shared.borrow(), key))) {
                    tracing::debug!("capture {key}: restarting ({})", if a.dead.get() { "stream failed" } else { "no buffers" });
                    to_stop.push(key.clone());
                    cooldown.borrow_mut().insert(key.clone(), now + Duration::from_secs(1));
                    continue;
                }
                if a.monitor {
                    // Sink no longer running (nothing plays): drop our stream so nothing of ours lingers.
                    if monitor_running(&shared.borrow(), key) {
                        a.idle_since.set(None);
                    } else {
                        let since = a.idle_since.get().unwrap_or_else(|| {
                            a.idle_since.set(Some(now));
                            now
                        });
                        if now.duration_since(since).as_secs_f64() >= 1.5 {
                            to_stop.push(key.clone());
                            continue;
                        }
                    }
                    let limit = if a.probe && !a.sounded.get() { 0.35 } else { 2.0 };
                    let silent_for = a.silent_since.get().map(|t| now.duration_since(t).as_secs_f64());
                    let stale = a.started.elapsed().as_secs_f64() > 3.0 && !a.sounded.get() && a.silent_since.get().is_none();
                    if silent_for.is_some_and(|s| s >= limit) || stale {
                        to_stop.push(key.clone());
                        cooldown.borrow_mut().insert(key.clone(), now + Duration::from_secs(4));
                    }
                }
            }
        }
    }
    for k in to_stop {
        if let Some(a) = active.borrow_mut().remove(&k) {
            let _ = a.stream.disconnect();
            let _ = events.send(Event::Active(k, false));
        }
    }

    // Start wanted streams.
    failures.borrow_mut().retain(|k, _| desired.iter().any(|d| &d.key == k));
    for d in &desired {
        if active.borrow().contains_key(&d.key) {
            continue;
        }
        let (monitor, target): (bool, Option<String>) = if d.key == "default" {
            (true, None)
        } else if let Some(n) = d.key.strip_prefix("sink:") {
            (true, Some(n.to_string()))
        } else if d.key == "input:default" {
            (false, None)
        } else if let Some(n) = d.key.strip_prefix("input:") {
            (false, Some(n.to_string()))
        } else {
            continue;
        };
        if cooldown.borrow().get(&d.key).is_some_and(|t| now < *t) {
            continue;
        }
        if monitor {
            let s = shared.borrow();
            let running = match &target {
                Some(n) => node_running(&s, "sink", Some(n)),
                None => match &snapshot.0 {
                    Some(n) => node_running(&s, "sink", Some(n)),
                    None => node_running(&s, "sink", None),
                },
            };
            if !running {
                continue;
            }
        } else {
            // Microphone / input: only when the device exists.
            let s = shared.borrow();
            if let Some(n) = &target {
                if !s.nodes.values().any(|r| r.kind == "source" && &r.name == n) {
                    continue;
                }
            } else if snapshot.1.is_none() && !s.nodes.values().any(|r| r.kind == "source") {
                continue;
            }
        }
        let probe = cooldown.borrow().contains_key(&d.key);
        let bound_sink = if d.key == "default" { snapshot.0.clone() } else { None };
        match start_stream(core, d, monitor, target.as_deref(), probe, bound_sink, events) {
            Ok(a) => {
                if failures.borrow_mut().remove(&d.key).is_some() {
                    tracing::info!("capture {} started again", d.key);
                }
                active.borrow_mut().insert(d.key.clone(), a);
                let _ = events.send(Event::Active(d.key.clone(), true));
            }
            Err(e) => {
                // Not again on the next tick (four times a second): that flooded the journal for hours.
                let mut f = failures.borrow_mut();
                let n = f.entry(d.key.clone()).or_insert(0);
                *n = n.saturating_add(1);
                if *n == 1 || n.is_power_of_two() {
                    tracing::warn!("could not start capture {} (attempt {n}): {e}", d.key);
                }
                cooldown.borrow_mut().insert(d.key.clone(), now + start_retry_delay(*n));
            }
        }
    }
}

fn start_stream(
    core: &pw::core::CoreRc,
    req: &SourceReq,
    monitor: bool,
    target: Option<&str>,
    probe: bool,
    bound_sink: Option<String>,
    events: &UnboundedSender<Event>,
) -> Result<Active, pw::Error> {
    let mut props = properties! {
        *pw::keys::MEDIA_TYPE => "Audio",
        *pw::keys::MEDIA_CATEGORY => "Capture",
        *pw::keys::MEDIA_ROLE => "Music",
        *pw::keys::APP_NAME => "Deskpulse",
        *pw::keys::NODE_NAME => "deskpulse-visualizer",
        *pw::keys::NODE_DESCRIPTION => "Deskpulse sound visualizer",
        // Passive links never keep the sink or the hardware awake.
        *pw::keys::NODE_PASSIVE => "true",
        *pw::keys::NODE_LATENCY => "512/48000",
    };
    if monitor {
        // Hide output-monitor streams from GNOME's microphone privacy indicator.
        props.insert(*pw::keys::MEDIA_CLASS, "Stream/Input/Audio/Internal");
        props.insert(*pw::keys::STREAM_CAPTURE_SINK, "true");
    } else {
        // Real microphone inputs keep the standard class so GNOME shows the mic privacy indicator.
        props.insert(*pw::keys::MEDIA_CLASS, "Stream/Input/Audio");
    }
    if let Some(t) = target {
        props.insert("target.object", t);
    }
    let stream = pw::stream::StreamRc::new(core.clone(), "deskpulse-capture", props)?;
    let stereo = Rc::new(Cell::new(req.stereo));
    let silent_since = Rc::new(Cell::new(None));
    let sounded = Rc::new(Cell::new(false));
    let last_buffer = Rc::new(Cell::new(Instant::now()));
    let dead = Rc::new(Cell::new(false));
    let dead_cb = dead.clone();
    let data = StreamData {
        key: req.key.clone(),
        rate: 48000.0,
        channels: 2,
        analyzer: None,
        samples_buf: Vec::with_capacity(2048),
        stereo: stereo.clone(),
        last_emit: Instant::now() - Duration::from_secs(1),
        silent_since: silent_since.clone(),
        sounded: sounded.clone(),
        last_buffer: last_buffer.clone(),
        tx: events.clone(),
    };
    let listener = stream
        .add_local_listener_with_user_data(data)
        .state_changed(move |_, _, old, new| {
            use pw::stream::StreamState as S;
            // Going back to "unconnected" after having been connected, or an error, means the stream is gone.
            if matches!(new, S::Error(_)) || (new == S::Unconnected && old != S::Unconnected) {
                dead_cb.set(true);
            }
        })
        .param_changed(|_, d, id, param| {
            let Some(param) = param else { return };
            if id != spa::param::ParamType::Format.as_raw() {
                return;
            }
            let Ok((mt, ms)) = spa::param::format_utils::parse_format(param) else { return };
            if mt != spa::param::format::MediaType::Audio || ms != spa::param::format::MediaSubtype::Raw {
                return;
            }
            let mut info = spa::param::audio::AudioInfoRaw::default();
            if info.parse(param).is_ok() {
                let rate = info.rate();
                if rate > 0 {
                    d.rate = rate as f32;
                }
                d.channels = (info.channels() as usize).max(1);
                d.analyzer = Some(Analyzer::new(d.rate));
            }
        })
        .process(|stream, d| {
            d.last_buffer.set(Instant::now());
            let Some(mut buffer) = stream.dequeue_buffer() else { return };
            let datas = buffer.datas_mut();
            let Some(data) = datas.first_mut() else { return };
            let chunk = data.chunk();
            let offset = chunk.offset() as usize;
            let size = chunk.size() as usize;
            let Some(bytes) = data.data() else { return };
            let start = offset.min(bytes.len());
            let slice = &bytes[start..];
            let n = (size / 4).min(slice.len() / 4);
            if n == 0 {
                return;
            }
            d.samples_buf.clear();
            d.samples_buf.extend(slice[..n * 4].as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
            let Some(an) = d.analyzer.as_mut() else { return };
            an.push(&d.samples_buf, d.channels);
            let now = Instant::now();
            let dt = now.duration_since(d.last_emit).as_secs_f32();
            if dt < 0.0155 {
                return;
            }
            d.last_emit = now;
            let frame = an.process(d.stereo.get(), dt.min(0.1));
            if frame.silent {
                if d.silent_since.get().is_none() {
                    d.silent_since.set(Some(now));
                }
            } else {
                d.silent_since.set(None);
                d.sounded.set(true);
            }
            let _ = d.tx.send(Event::Frame(d.key.clone(), Box::new(frame)));
        })
        .register()?;

    let mut audio_info = spa::param::audio::AudioInfoRaw::new();
    audio_info.set_format(spa::param::audio::AudioFormat::F32LE);
    let obj = spa::pod::Object {
        type_: spa::utils::SpaTypes::ObjectParamFormat.as_raw(),
        id: spa::param::ParamType::EnumFormat.as_raw(),
        properties: audio_info.into(),
    };
    let values: Vec<u8> = spa::pod::serialize::PodSerializer::serialize(std::io::Cursor::new(Vec::new()), &spa::pod::Value::Object(obj))
        .map_err(|_| pw::Error::CreationFailed)?
        .0
        .into_inner();
    let mut params = [spa::pod::Pod::from_bytes(&values).ok_or(pw::Error::CreationFailed)?];
    stream.connect(
        spa::utils::Direction::Input,
        None,
        pw::stream::StreamFlags::AUTOCONNECT | pw::stream::StreamFlags::MAP_BUFFERS,
        &mut params,
    )?;
    Ok(Active { stream, _listener: listener, stereo, silent_since, sounded, last_buffer, dead, started: Instant::now(), probe, monitor, bound_sink, idle_since: Cell::new(None) })
}

#[cfg(test)]
mod tests {
    use super::{start_retry_delay, Cmd, Handle};
    use std::time::{Duration, Instant};

    #[test]
    fn dropping_the_handle_never_waits_for_a_stuck_capture_thread() {
        // A capture thread that never reacts to Quit (it froze the daemon when the engine joined it).
        let (tx, _rx) = pipewire::channel::channel::<Cmd>();
        let (_keep, stuck) = std::sync::mpsc::channel::<()>();
        let join = std::thread::spawn(move || {
            let _ = stuck.recv_timeout(Duration::from_secs(30));
        });
        let h = Handle { tx, join: Some(join) };
        let t = Instant::now();
        drop(h);
        assert!(t.elapsed() < Duration::from_secs(1), "drop waited {:?} for the capture thread", t.elapsed());
    }

    #[test]
    fn failed_starts_back_off_instead_of_retrying_every_tick() {
        let s = |n| start_retry_delay(n).as_secs();
        assert_eq!([s(1), s(2), s(3), s(4), s(5), s(6), s(100)], [2, 4, 8, 16, 30, 30, 30]);
        // Even a bogus zero never means "right away".
        assert!(start_retry_delay(0) >= Duration::from_secs(2));
    }
}
