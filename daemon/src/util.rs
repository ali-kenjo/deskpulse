//! Small parsing helpers shared by the collectors.

use serde_json::Value;
use std::sync::{Mutex, MutexGuard};

/// Lock a mutex, recovering the inner state if a previous holder panicked rather than crashing the daemon.
pub fn lock_or_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| {
        tracing::error!("mutex was poisoned; recovering inner state");
        e.into_inner()
    })
}

pub fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub fn opt_f(v: Option<f64>) -> Value {
    match v {
        Some(x) if x.is_finite() => Value::from(round2(x)),
        _ => Value::Null,
    }
}

/// Parse "key: value" / "key=value" lines into pairs.
pub fn kv_lines(text: &str, sep: char) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|l| {
            let (k, v) = l.split_once(sep)?;
            Some((k.trim().to_string(), v.trim().to_string()))
        })
        .collect()
}

/// Parse a kB figure from /proc/meminfo style "123 kB" into bytes.
pub fn kb_to_bytes(s: &str) -> Option<u64> {
    s.split_whitespace().next()?.parse::<u64>().ok().map(|v| v * 1024)
}

/// Parse "0-3,5,7-9" CPU lists.
pub fn parse_cpu_list(s: &str) -> Vec<usize> {
    let mut out = Vec::new();
    for part in s.trim().split(',').filter(|p| !p.is_empty()) {
        if let Some((a, b)) = part.split_once('-') {
            if let (Ok(a), Ok(b)) = (a.parse::<usize>(), b.parse::<usize>()) {
                out.extend(a..=b);
            }
        } else if let Ok(n) = part.parse::<usize>() {
            out.push(n);
        }
    }
    out
}

/// "32K", "8192K", "1M" cache sizes to bytes.
pub fn parse_size_suffix(s: &str) -> Option<u64> {
    let s = s.trim();
    let (num, mul) = if let Some(n) = s.strip_suffix('K') {
        (n, 1024)
    } else if let Some(n) = s.strip_suffix('M') {
        (n, 1024 * 1024)
    } else if let Some(n) = s.strip_suffix('G') {
        (n, 1024 * 1024 * 1024)
    } else {
        (s, 1)
    };
    num.trim().parse::<u64>().ok().map(|v| v * mul)
}
