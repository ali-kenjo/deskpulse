//! Top processes grouped by application (cgroup scope → .desktop file). Expanded views only.

use crate::root::Root;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Instant;

/// Decode systemd's `\x2d` escapes.
pub fn unescape_unit(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        // `get` is None when the two bytes cut a multi-byte character in half: not an escape.
        if b[i] == b'\\' && b.get(i + 1) == Some(&b'x')
            && let Some(hex) = s.get(i + 2..i + 4)
            && let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 4;
                continue;
            }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Extract an application id from the last cgroup path component.
/// "app-gnome-firefox-5321.scope" → "firefox", "app-flatpak-org.gnome.Foo-12.scope" → "org.gnome.Foo".
pub fn app_id_from_cgroup(cgroup_text: &str) -> Option<String> {
    let line = cgroup_text.lines().find(|l| l.starts_with("0::")).or_else(|| cgroup_text.lines().next())?;
    let path = line.rsplit(':').next()?;
    for comp in path.rsplit('/') {
        let c = unescape_unit(comp);
        let stem = c.strip_suffix(".scope").or_else(|| c.strip_suffix(".service")).or_else(|| c.strip_suffix(".slice"));
        let Some(stem) = stem else { continue };
        if let Some(rest) = stem.strip_prefix("app-") {
            // Strip the trailing "-<pid>" or "@autostart" / "@<uuid>".
            let rest = rest.split('@').next().unwrap_or(rest);
            let mut parts: Vec<&str> = rest.split('-').collect();
            if parts.last().is_some_and(|p| p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty()) {
                parts.pop();
            }
            // Drop launcher prefix (gnome, flatpak, snap, kde …) when something remains.
            if parts.len() > 1 && ["gnome", "flatpak", "snap", "kde", "xdg"].contains(&parts[0]) {
                parts.remove(0);
            }
            let id = parts.join("-");
            if !id.is_empty() {
                return Some(id);
            }
        }
        if let Some(rest) = stem.strip_prefix("snap.") {
            return rest.split('.').next().map(String::from);
        }
    }
    None
}

#[derive(Clone, Default)]
pub struct DesktopEntry {
    pub name: String,
    pub icon: String,
}

pub struct DesktopIndex {
    dirs: Vec<String>,
    cache: HashMap<String, Option<DesktopEntry>>,
}

impl Default for DesktopIndex {
    fn default() -> Self {
        Self::new()
    }
}

impl DesktopIndex {
    pub fn new() -> Self {
        let mut dirs = vec![format!("{}/applications", std::env::var("XDG_DATA_HOME").unwrap_or_else(|_| format!("{}/.local/share", crate::root::home_dir().display())))];
        let data = std::env::var("XDG_DATA_DIRS").unwrap_or_else(|_| "/usr/local/share:/usr/share".into());
        for d in data.split(':').filter(|d| !d.is_empty()) {
            dirs.push(format!("{d}/applications"));
        }
        dirs.push("/var/lib/snapd/desktop/applications".into());
        dirs.push("/var/lib/flatpak/exports/share/applications".into());
        DesktopIndex { dirs, cache: HashMap::new() }
    }

    pub fn lookup(&mut self, id: &str) -> Option<DesktopEntry> {
        if id.is_empty() || id.contains('/') || id.contains('\0') || id.contains("..") {
            return None;
        }
        if let Some(c) = self.cache.get(id) {
            return c.clone();
        }
        let mut found = None;
        'outer: for d in &self.dirs {
            for cand in [id.to_string(), id.to_lowercase(), format!("org.gnome.{id}"), format!("{id}_{id}")] {
                if let Ok(text) = std::fs::read_to_string(format!("{d}/{cand}.desktop")) {
                    found = Some(parse_desktop(&text));
                    break 'outer;
                }
            }
        }
        self.cache.insert(id.to_string(), found.clone());
        found
    }
}

pub fn parse_desktop(text: &str) -> DesktopEntry {
    let mut e = DesktopEntry::default();
    let mut in_entry = false;
    for l in text.lines() {
        if l.starts_with('[') {
            in_entry = l == "[Desktop Entry]";
            continue;
        }
        if !in_entry {
            continue;
        }
        if let Some(v) = l.strip_prefix("Name=") {
            e.name = v.to_string();
        } else if let Some(v) = l.strip_prefix("Icon=") {
            e.icon = v.to_string();
        }
    }
    e
}

#[derive(Clone)]
struct ProcStat {
    ticks: u64,
    start: Instant,
}

pub struct Procs {
    root: Root,
    prev: HashMap<u32, ProcStat>,
    desktop: DesktopIndex,
    clk_tck: f64,
    page: u64,
    threads: f64,
}

struct Group {
    key: String,
    name: String,
    icon: String,
    count: u32,
    cpu_ticks_delta: f64,
    rss: u64,
    pss: u64,
}

impl Procs {
    pub fn new(root: &Root, threads: usize) -> Self {
        let clk = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as f64;
        let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) }.max(4096) as u64;
        Procs { root: root.clone(), prev: HashMap::new(), desktop: DesktopIndex::new(), clk_tck: clk, page, threads: threads.max(1) as f64 }
    }

    /// Returns {"cpu":[…top 5…], "mem":[…top 5…]}.
    pub fn sample(&mut self, top_n: usize) -> Value {
        let now = Instant::now();
        let mut groups: HashMap<String, Group> = HashMap::new();
        let mut new_prev: HashMap<u32, ProcStat> = HashMap::new();
        let mut elapsed_any = 0.0f64;
        let mut pid_group: Vec<(u32, String)> = Vec::new();
        for e in self.root.list("/proc") {
            let Ok(pid) = e.parse::<u32>() else { continue };
            let Some(stat) = self.root.read(&format!("/proc/{pid}/stat")) else { continue };
            // comm may contain spaces/parens: split between first '(' and last ')'.
            let (Some(start), Some(end)) = (stat.find('('), stat.rfind(')')) else { continue };
            if start >= end {
                continue;
            }
            let comm = stat[start + 1..end].to_string();
            let Some(rest) = stat.get(end + 1..) else { continue };
            let f: Vec<&str> = rest.split_whitespace().collect();
            // fields after ')' start at state (index 0): utime = 11, stime = 12
            let ticks: u64 = f.get(11).and_then(|x| x.parse::<u64>().ok()).unwrap_or(0) + f.get(12).and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
            let rss_pages: u64 = self
                .root
                .read(&format!("/proc/{pid}/statm"))
                .and_then(|s| s.split_whitespace().nth(1).and_then(|x| x.parse().ok()))
                .unwrap_or(0);
            let delta = match self.prev.get(&pid) {
                Some(p) => {
                    elapsed_any = elapsed_any.max(now.duration_since(p.start).as_secs_f64());
                    ticks.saturating_sub(p.ticks) as f64
                }
                None => 0.0,
            };
            new_prev.insert(pid, ProcStat { ticks, start: now });
            let cg = self.root.read(&format!("/proc/{pid}/cgroup")).unwrap_or_default();
            let app = app_id_from_cgroup(&cg);
            let (key, name, icon) = match app {
                Some(id) => match self.desktop.lookup(&id) {
                    Some(d) if !d.name.is_empty() => (id, d.name, d.icon),
                    _ => (id.clone(), id.clone(), String::new()),
                },
                None => (format!("proc:{comm}"), comm.clone(), String::new()),
            };
            let g = groups.entry(key.clone()).or_insert(Group { key, name, icon, count: 0, cpu_ticks_delta: 0.0, rss: 0, pss: 0 });
            g.count += 1;
            g.cpu_ticks_delta += delta;
            g.rss += rss_pages * self.page;
            pid_group.push((pid, g.key.clone()));
        }
        self.prev = new_prev;
        let dt = elapsed_any.max(0.001);
        let mut list: Vec<&mut Group> = groups.values_mut().collect();

        // PSS (proportional) for the biggest RSS groups only: smaps_rollup is not free.
        list.sort_by_key(|g| std::cmp::Reverse(g.rss));
        let big: Vec<String> = list.iter().take(12).map(|g| g.key.clone()).collect();
        let mut pss_by_group: HashMap<String, u64> = HashMap::new();
        for (pid, key) in &pid_group {
            if !big.contains(key) {
                continue;
            }
            if let Some(t) = self.root.read(&format!("/proc/{pid}/smaps_rollup"))
                && let Some(l) = t.lines().find(|l| l.starts_with("Pss:"))
                    && let Some(kb) = l.split_whitespace().nth(1).and_then(|x| x.parse::<u64>().ok()) {
                        *pss_by_group.entry(key.clone()).or_insert(0) += kb * 1024;
                    }
        }
        for g in list.iter_mut() {
            if let Some(p) = pss_by_group.get(&g.key) {
                g.pss = *p;
            }
        }
        let to_json = |g: &Group| {
            let cpu_core = 100.0 * g.cpu_ticks_delta / self.clk_tck / dt;
            json!({
                "id": g.key, "name": g.name, "icon": g.icon, "count": g.count,
                "cpu_pct": (cpu_core / self.threads * 10.0).round() / 10.0,
                "cpu_core_pct": (cpu_core * 10.0).round() / 10.0,
                "mem": if g.pss > 0 { g.pss } else { g.rss }, "mem_kind": if g.pss > 0 { "pss" } else { "rss" },
            })
        };
        let mut by_cpu: Vec<&&mut Group> = list.iter().collect();
        by_cpu.sort_by(|a, b| b.cpu_ticks_delta.partial_cmp(&a.cpu_ticks_delta).unwrap_or(std::cmp::Ordering::Equal));
        let cpu: Vec<Value> = by_cpu.iter().take(top_n).filter(|g| g.cpu_ticks_delta > 0.0).map(|g| to_json(g)).collect();
        let mut by_mem: Vec<&&mut Group> = list.iter().collect();
        by_mem.sort_by(|a, b| {
            let am = if a.pss > 0 { a.pss } else { a.rss };
            let bm = if b.pss > 0 { b.pss } else { b.rss };
            bm.cmp(&am)
        });
        let mem: Vec<Value> = by_mem.iter().take(top_n).map(|g| to_json(g)).collect();
        json!({ "cpu": cpu, "mem": mem })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cgroup_app_ids() {
        let cg = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-firefox-5321.scope\n";
        assert_eq!(app_id_from_cgroup(cg).as_deref(), Some("firefox"));
        let cg = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-flatpak-org.gnome.Calculator-9.scope\n";
        assert_eq!(app_id_from_cgroup(cg).as_deref(), Some("org.gnome.Calculator"));
        let cg = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-google\\x2dchrome-77.scope\n";
        assert_eq!(app_id_from_cgroup(cg).as_deref(), Some("google-chrome"));
        let cg = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.gnome.Terminal.slice/vte-spawn-1.scope\n";
        assert_eq!(app_id_from_cgroup(cg).as_deref(), Some("org.gnome.Terminal"));
        assert_eq!(app_id_from_cgroup("0::/init.scope\n"), None);
    }

    #[test]
    fn desktop_parse() {
        let e = parse_desktop("[Desktop Entry]\nName=Firefox\nIcon=firefox\n[Desktop Action x]\nName=Other\n");
        assert_eq!(e.name, "Firefox");
        assert_eq!(e.icon, "firefox");
    }

    #[test]
    fn unescape() {
        assert_eq!(unescape_unit("a\\x2db"), "a-b");
        assert_eq!(unescape_unit("plain"), "plain");
        assert_eq!(unescape_unit("a\\x2d"), "a-");
        assert_eq!(unescape_unit("a\\xaébc"), "a\\xaébc", "no panic on a multi-byte character after \\x");
    }

    #[test]
    fn malformed_stat_and_path_traversal_id_are_safe() {
        let dir = std::env::temp_dir().join(format!("deskpulse-procs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("proc/42")).unwrap();
        // Truncated /proc/42/stat ending immediately at ')' must not panic.
        std::fs::write(dir.join("proc/42/stat"), "42 (weird)").unwrap();
        let mut p = Procs::new(&Root::fixture(&dir), 4);
        let _ = p.sample(5);
        let mut idx = DesktopIndex::new();
        assert!(idx.lookup("../etc/passwd").is_none());
        assert!(idx.lookup("foo/bar").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
