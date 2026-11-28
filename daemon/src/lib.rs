//! deskpulsed: the Deskpulse backend. A library so tests can reach the collectors; the binary is `main.rs`.

pub mod alerts;
pub mod audio;
pub mod caps;
pub mod collect;
pub mod config;
pub mod consts;
pub mod dbus;
pub mod engine;
pub mod history;
pub mod media;
pub mod mock;
pub mod net_fetch;
pub mod nm;
pub mod power;
pub mod privileged;
pub mod root;
pub mod util;
