//! Ring buffers per metric: 1 s resolution for the last hour, 1 min for the last 24 h.

use std::collections::{HashMap, VecDeque};

pub const SEC_CAP: usize = 3600;
pub const MIN_CAP: usize = 1440;

#[derive(Default)]
struct Series {
    sec: VecDeque<(i64, f32)>,
    min: VecDeque<(i64, f32)>,
    acc_minute: i64,
    acc_sum: f64,
    acc_n: u32,
}

impl Series {
    fn push(&mut self, ts_ms: i64, v: f64) {
        // Keep one point per second: replace the last one if it is in the same second,
        // without prematurely dropping the oldest point when already at capacity.
        match self.sec.back_mut() {
            Some(last) if last.0 / 1000 == ts_ms / 1000 => *last = (ts_ms, v as f32),
            _ => {
                if self.sec.len() == SEC_CAP {
                    self.sec.pop_front();
                }
                self.sec.push_back((ts_ms, v as f32));
            }
        }
        let minute = ts_ms / 60_000;
        if self.acc_n > 0 && minute != self.acc_minute {
            if self.min.len() == MIN_CAP {
                self.min.pop_front();
            }
            self.min.push_back((self.acc_minute * 60_000 + 30_000, (self.acc_sum / self.acc_n as f64) as f32));
            self.acc_sum = 0.0;
            self.acc_n = 0;
        }
        self.acc_minute = minute;
        self.acc_sum += v;
        self.acc_n += 1;
    }
}

#[derive(Default)]
pub struct History {
    map: HashMap<String, Series>,
}

impl History {
    pub fn push(&mut self, metric: &str, ts_ms: i64, v: f64) {
        if !v.is_finite() {
            return;
        }
        self.map.entry(metric.to_string()).or_default().push(ts_ms, v);
    }

    /// Points of the last `seconds` seconds up to `now_ms`: per-second data for up to an hour,
    /// per-minute averages beyond that.
    pub fn get(&self, metric: &str, seconds: u32, now_ms: i64) -> Vec<(i64, f64)> {
        let Some(s) = self.map.get(metric) else { return Vec::new() };
        let from = now_ms - seconds as i64 * 1000;
        if seconds as usize <= SEC_CAP {
            s.sec.iter().filter(|(t, _)| *t >= from).map(|(t, v)| (*t, *v as f64)).collect()
        } else {
            let mut out: Vec<(i64, f64)> = s.min.iter().filter(|(t, _)| *t >= from).map(|(t, v)| (*t, *v as f64)).collect();
            // Append the still-open minute so the graph reaches "now".
            if s.acc_n > 0 {
                out.push((s.acc_minute * 60_000 + 30_000, s.acc_sum / s.acc_n as f64));
            }
            out
        }
    }

    pub fn metrics(&self) -> Vec<String> {
        let mut v: Vec<String> = self.map.keys().cloned().collect();
        v.sort();
        v
    }

    pub fn approx_bytes(&self) -> usize {
        self.map.values().map(|s| (s.sec.len() + s.min.len()) * 16).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn per_second_ring() {
        let mut h = History::default();
        for i in 0..4000i64 {
            h.push("cpu.usage", i * 1000, i as f64);
        }
        let all = h.get("cpu.usage", 3600, 3_999_000);
        assert_eq!(all.len(), 3600.min(all.len()));
        assert!(all.len() <= SEC_CAP);
        assert_eq!(all.last().unwrap().1, 3999.0);
        let recent = h.get("cpu.usage", 60, 3_999_000);
        assert_eq!(recent.len(), 61);
    }

    #[test]
    fn minute_averages() {
        let mut h = History::default();
        for i in 0..(10 * 60) as i64 {
            h.push("m", i * 1000, if i < 60 { 10.0 } else { 20.0 });
        }
        let pts = h.get("m", 86_400, 600_000);
        assert!(pts.len() >= 9);
        assert!((pts[0].1 - 10.0).abs() < 1e-6);
        assert!((pts[1].1 - 20.0).abs() < 1e-6);
    }

    #[test]
    fn unknown_metric_and_nan() {
        let mut h = History::default();
        h.push("x", 0, f64::NAN);
        assert!(h.get("x", 10, 0).is_empty());
        assert!(h.get("nope", 10, 0).is_empty());
    }

    #[test]
    fn same_second_replaces() {
        let mut h = History::default();
        h.push("a", 1000, 1.0);
        h.push("a", 1500, 2.0);
        assert_eq!(h.get("a", 10, 2000).len(), 1);
    }

    #[test]
    fn same_second_at_capacity_keeps_full_window() {
        let mut h = History::default();
        for i in 0..SEC_CAP as i64 {
            h.push("a", i * 1000, i as f64);
        }
        // Sub-second update in the same final second must overwrite in place without shrinking the ring.
        h.push("a", (SEC_CAP as i64 - 1) * 1000 + 500, 9999.0);
        let pts = h.get("a", SEC_CAP as u32, SEC_CAP as i64 * 1000);
        assert_eq!(pts.len(), SEC_CAP);
        assert_eq!(pts.last().unwrap().1, 9999.0);
    }
}
