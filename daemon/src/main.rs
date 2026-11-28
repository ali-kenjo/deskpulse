mod alerts;
mod audio;
mod caps;
mod collect;
mod config;
mod consts;
mod dbus;
mod engine;
mod history;
mod media;
mod mock;
mod net_fetch;
mod nm;
mod power;
mod privileged;
mod root;
mod util;

use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tracing_subscriber::prelude::*;

struct Flags {
    probe: bool,
    dump: bool,
    mock: bool,
    sysroot: Option<String>,
    help: bool,
    verbose: bool,
}

fn parse_flags() -> Result<Flags, String> {
    let mut f = Flags { probe: false, dump: false, mock: false, sysroot: None, help: false, verbose: false };
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "--probe" => f.probe = true,
            "--dump" => f.dump = true,
            "--mock" => f.mock = true,
            "--sysroot" => f.sysroot = Some(it.next().ok_or("--sysroot needs a directory")?),
            "-v" | "--verbose" => f.verbose = true,
            "-h" | "--help" => f.help = true,
            other => return Err(format!("unknown argument '{other}' (try --help)")),
        }
    }
    Ok(f)
}

const HELP: &str = "deskpulsed - Deskpulse backend daemon\n\n\
Usage: deskpulsed [OPTIONS]\n\n\
  --probe          print the capability report (JSON) and exit\n\
  --dump           print one JSON snapshot of every collector and exit\n\
  --sysroot DIR    read /proc and /sys from a fixture tree\n\
  --mock           serve synthetic data (UI work, screenshots)\n\
  -v, --verbose    log debug output to stderr\n\
  -h, --help       show this help\n\n\
Without options the daemon registers io.github.ali_kenjo.Deskpulse1 on the session bus.\n";

fn init_logging(verbose: bool) {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(if verbose { "debug" } else { "info" }));
    let registry = tracing_subscriber::registry().with(filter);
    // Under systemd use the journal; interactively write to stderr.
    let on_journal = std::env::var_os("JOURNAL_STREAM").is_some() && !verbose;
    if on_journal {
        if let Ok(j) = tracing_journald::layer() {
            registry.with(j).init();
            return;
        }
    }
    registry.with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr).with_target(false)).init();
}

fn probe_json(root: &root::Root) -> Value {
    let inputs = caps::CapInputs {
        networkmanager: true,
        upower: true,
        power_profiles: true,
        pipewire: std::env::var("XDG_RUNTIME_DIR").map(|d| std::path::Path::new(&d).join("pipewire-0").exists()).unwrap_or(false),
        usage_db: true,
        icmp_ok: caps::icmp_allowed(),
        rapl_readable: collect::cpu::Cpu::new(root).power_readable(),
        nvml_failed: false,
    };
    let gpus = collect::gpu::Gpus::new(root);
    json!({
        "daemon": { "version": env!("CARGO_PKG_VERSION"), "api_version": consts::API_VERSION },
        "capabilities": caps::compute(root, &inputs)["capabilities"],
        "cpu": collect::cpu::Cpu::static_info(root),
        "memory": ram::read_hardware(root).map(|h| ram::hardware_json(&h, false)),
        "gpu": gpus.static_info(),
    })
}

use collect::ram;

async fn dump(root: &root::Root) -> Value {
    let mut cpu = collect::cpu::Cpu::new(root);
    let mut gpus = collect::gpu::Gpus::new(root);
    let mut net = collect::net::Net::new(root);
    let _ = cpu.sample(true, false, None);
    let _ = net.sample("auto");
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    json!({
        "cpu": cpu.sample(true, false, None),
        "ram": ram::sample(root, true),
        "gpu": gpus.sample(true),
        "net": net.sample("auto"),
    })
}

fn main() {
    let flags = match parse_flags() {
        Ok(f) => f,
        Err(e) => {
            eprintln!("deskpulsed: {e}");
            std::process::exit(2);
        }
    };
    if flags.help {
        print!("{HELP}");
        return;
    }
    // Always parse tool output as C locale: translated text breaks the parsers.
    // SAFETY: called before any thread is started.
    unsafe { std::env::set_var("LC_ALL", "C") };
    let root = match &flags.sysroot {
        Some(d) => root::Root::fixture(d),
        None => root::Root::real(),
    };
    if flags.probe {
        println!("{}", serde_json::to_string_pretty(&probe_json(&root)).unwrap());
        return;
    }
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().thread_name("deskpulsed").build().expect("tokio runtime");
    if flags.dump {
        rt.block_on(async { println!("{}", serde_json::to_string_pretty(&dump(&root).await).unwrap()) });
        return;
    }
    init_logging(flags.verbose);
    if let Err(e) = rt.block_on(serve(root, flags.mock)) {
        tracing::error!("fatal: {e}");
        std::process::exit(1);
    }
}

async fn serve(root: root::Root, mock: bool) -> zbus::Result<()> {
    tracing::info!("deskpulsed {} starting{}", env!("CARGO_PKG_VERSION"), if mock { " (mock data)" } else { "" });
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let usage = if mock {
        None
    } else {
        collect::usage::UsageStore::open(&root::state_dir().join("usage.db")).map_err(|e| tracing::warn!("usage store unavailable: {e}")).ok()
    };
    let shared = Arc::new(engine::Shared {
        static_info: Mutex::new(Default::default()),
        caps: Mutex::new(Value::Null),
        history: Mutex::new(history::History::default()),
        devices: Mutex::new(Vec::new()),
        usage: Mutex::new(usage),
        media: Mutex::new(Value::Null),
        config: Mutex::new(config::Config::default()),
        mock,
    });
    let conn_for_iface = zbus::Connection::session().await?;
    let iface = dbus::Iface { tx: cmd_tx.clone(), shared: shared.clone(), conn: conn_for_iface.clone() };
    conn_for_iface.object_server().at(consts::OBJECT_PATH, iface).await?;
    conn_for_iface.request_name(consts::BUS_NAME).await?;
    let system = zbus::Connection::system().await.ok();
    if system.is_none() {
        tracing::warn!("system bus unavailable: battery state, power profile and NetworkManager details are off");
    }

    // Drop subscriptions of clients that vanish from the bus.
    {
        let tx = cmd_tx.clone();
        let c = conn_for_iface.clone();
        tokio::spawn(async move {
            let Ok(proxy) = zbus::fdo::DBusProxy::new(&c).await else { return };
            let Ok(mut stream) = proxy.receive_name_owner_changed().await else { return };
            use futures_lite::StreamExt;
            while let Some(sig) = stream.next().await {
                if let Ok(args) = sig.args() {
                    if args.new_owner().is_none() {
                        if let Some(old) = args.old_owner().as_ref() {
                            let _ = tx.send(engine::Cmd::SenderGone(old.to_string()));
                        }
                    }
                }
            }
        });
    }
    // Clean shutdown on SIGTERM/SIGINT.
    {
        let tx = cmd_tx.clone();
        tokio::spawn(async move {
            let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("sigterm");
            tokio::select! {
                _ = term.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            let _ = tx.send(engine::Cmd::Shutdown);
        });
    }
    engine::run(engine::EngineArgs { root, mock, conn: conn_for_iface, system, shared, cmd_tx, cmd_rx }).await;
    tracing::info!("deskpulsed stopped");
    Ok(())
}
