//! Access to /proc and /sys, optionally re-rooted at a fixture tree (`--sysroot DIR`).

use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Root {
    base: Option<PathBuf>,
}

impl Root {
    pub fn real() -> Self {
        Root { base: None }
    }

    pub fn fixture(dir: impl Into<PathBuf>) -> Self {
        Root { base: Some(dir.into()) }
    }

    pub fn is_fixture(&self) -> bool {
        self.base.is_some()
    }

    /// Map an absolute path ("/proc/stat") into this root.
    pub fn p(&self, abs: &str) -> PathBuf {
        match &self.base {
            None => PathBuf::from(abs),
            Some(b) => b.join(abs.trim_start_matches('/')),
        }
    }

    pub fn read(&self, abs: &str) -> Option<String> {
        fs::read_to_string(self.p(abs)).ok()
    }

    pub fn read_trim(&self, abs: &str) -> Option<String> {
        self.read(abs).map(|s| s.trim().to_string())
    }

    pub fn read_num<T: std::str::FromStr>(&self, abs: &str) -> Option<T> {
        self.read_trim(abs)?.parse().ok()
    }

    pub fn exists(&self, abs: &str) -> bool {
        self.p(abs).exists()
    }

    /// Sorted entry names of a directory.
    pub fn list(&self, abs: &str) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(self.p(abs))
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        v.sort_by(|a, b| natural_cmp(a, b));
        v
    }

    /// Resolve a symlink target's final path component (e.g. the driver name).
    pub fn link_name(&self, abs: &str) -> Option<String> {
        let t = fs::read_link(self.p(abs)).ok()?;
        t.file_name().map(|s| s.to_string_lossy().into_owned())
    }
}

/// Natural ordering so cpu2 < cpu10 and hwmon9 < hwmon10.
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (pa, na) = split_num(a);
    let (pb, nb) = split_num(b);
    pa.cmp(&pb).then(na.cmp(&nb)).then(a.cmp(b))
}

fn split_num(s: &str) -> (&str, u64) {
    let idx = s.find(|c: char| c.is_ascii_digit()).unwrap_or(s.len());
    let (prefix, rest) = s.split_at(idx);
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    (prefix, digits.parse().unwrap_or(0))
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/tmp"))
}

fn xdg(var: &str, fallback: &str) -> PathBuf {
    match std::env::var_os(var) {
        Some(v) if !v.is_empty() => PathBuf::from(v),
        _ => home_dir().join(fallback),
    }
}

pub fn state_dir() -> PathBuf {
    xdg("XDG_STATE_HOME", ".local/state").join(crate::consts::DIR_NAME)
}

pub fn cache_dir() -> PathBuf {
    xdg("XDG_CACHE_HOME", ".cache").join(crate::consts::DIR_NAME)
}

pub fn ensure_dir(p: &Path) {
    let _ = fs::create_dir_all(p);
}
