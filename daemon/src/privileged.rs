//! Opt-in features that need root. Always through pkexec (the user sees the password prompt),
//! always reversible. The root-owned helper only exists in the .deb install.

use crate::collect::ram;
use crate::consts;
use serde_json::{json, Value};
use tokio::process::Command;

fn username_of(uid: u32) -> Option<String> {
    let mut buf = vec![0u8; 4096];
    let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
    let mut result: *mut libc::passwd = std::ptr::null_mut();
    let rc = unsafe { libc::getpwuid_r(uid, &mut pwd, buf.as_mut_ptr() as *mut libc::c_char, buf.len(), &mut result) };
    if rc != 0 || result.is_null() || pwd.pw_name.is_null() {
        return None;
    }
    Some(unsafe { std::ffi::CStr::from_ptr(pwd.pw_name).to_string_lossy().into_owned() })
}

pub async fn run(action: &str, uid: Option<u32>) -> Value {
    match action {
        "enable-power-readings" | "disable-power-readings" => {
            if !std::path::Path::new(consts::HELPER_PATH).exists() {
                return json!({ "ok": false, "message": "The privileged helper is only installed by the .deb package. Install the package to use this option." });
            }
            let Some(user) = uid.and_then(username_of) else {
                return json!({ "ok": false, "message": "Could not determine your user name." });
            };
            let sub = if action.starts_with("enable") { "enable-power" } else { "disable-power" };
            match Command::new("pkexec").arg(consts::HELPER_PATH).arg(sub).arg(&user).output().await {
                Ok(o) if o.status.success() => {
                    let msg = if sub == "enable-power" {
                        "Done. Log out and back in so the new group membership takes effect."
                    } else {
                        "Done. Power readings are switched off again."
                    };
                    json!({ "ok": true, "message": msg })
                }
                Ok(o) => json!({ "ok": false, "message": failure_text(&o) }),
                Err(e) => json!({ "ok": false, "message": format!("Could not start pkexec: {e}") }),
            }
        }
        "read-memory-details" => {
            // Prefer the root-owned helper (which hardcodes `dmidecode -t memory` without exposing arbitrary
            // dmidecode arguments in Polkit); fall back to dmidecode directly in dev/test runs without the .deb.
            let mut cmd = Command::new("pkexec");
            if std::path::Path::new(consts::HELPER_PATH).exists() {
                cmd.args([consts::HELPER_PATH, "read-memory"]);
            } else {
                cmd.args(["/usr/sbin/dmidecode", "-t", "memory"]);
            }
            match cmd.env("LC_ALL", "C").output().await {
                Ok(o) if o.status.success() => {
                    let text = String::from_utf8_lossy(&o.stdout).into_owned();
                    let hw = ram::parse_dmidecode(&text);
                    if hw.modules.is_empty() {
                        return json!({ "ok": false, "message": "dmidecode returned no installed memory modules." });
                    }
                    let dir = crate::root::cache_dir();
                    crate::root::ensure_dir(&dir);
                    if let Err(e) = std::fs::write(dir.join("dmidecode-memory.txt"), &text) {
                        return json!({ "ok": false, "message": format!("Could not cache the result: {e}") });
                    }
                    json!({ "ok": true, "message": format!("Read {} memory module(s). The result is cached.", hw.modules.len()) })
                }
                Ok(o) => json!({ "ok": false, "message": failure_text(&o) }),
                Err(e) => json!({ "ok": false, "message": format!("Could not start pkexec: {e}") }),
            }
        }
        _ => json!({ "ok": false, "message": format!("Unknown action '{action}'.") }),
    }
}

fn failure_text(o: &std::process::Output) -> String {
    match o.status.code() {
        Some(126) => "Authentication was cancelled.".into(),
        Some(127) => "Authentication failed.".into(),
        _ => {
            let err = String::from_utf8_lossy(&o.stderr);
            let first = err.lines().next().unwrap_or("The command failed.");
            first.to_string()
        }
    }
}
