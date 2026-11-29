//! Alert rules with threshold, duration, hysteresis and cooldown.

use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Clone, Debug)]
pub struct Rule {
    pub enabled: bool,
    pub threshold: f64,
    pub duration_s: f64,
    pub hysteresis: f64,
    pub cooldown_s: f64,
}

#[derive(Default, Clone)]
struct State {
    above_since: Option<f64>,
    active: bool,
    last_fired: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Alert {
    pub rule: String,
    pub title: String,
    pub body: String,
    pub value: f64,
    pub threshold: f64,
    pub severity: &'static str,
}

/// Which topics were actually sampled in a tick. Rules for topics not sampled this tick are skipped
/// without resetting their duration timer (otherwise out-of-phase subscriptions wipe pending alerts).
#[derive(Clone, Copy, Debug)]
pub struct SampledTopics {
    pub cpu: bool,
    pub ram: bool,
    pub gpu: bool,
    pub net: bool,
}

impl Default for SampledTopics {
    fn default() -> Self {
        SampledTopics { cpu: true, ram: true, gpu: true, net: true }
    }
}

/// Values the rules look at, in each tick.
#[derive(Default, Clone, Debug)]
pub struct Inputs {
    pub sampled: SampledTopics,
    pub cpu_temp: Option<f64>,
    pub cpu_temp_default: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub gpu_temp_default: Option<f64>,
    pub ram_pct: Option<f64>,
    pub swap_pct: Option<f64>,
    pub cpu_usage: Option<f64>,
    pub net_connected: Option<bool>,
}

pub struct Engine {
    pub rules: HashMap<String, Rule>,
    state: HashMap<String, State>,
}

fn default_rules() -> HashMap<String, Rule> {
    let mk = |th: f64, dur: f64, hy: f64, cd: f64| Rule { enabled: true, threshold: th, duration_s: dur, hysteresis: hy, cooldown_s: cd };
    HashMap::from([
        // threshold 0 = derive from the sensor's own limit (minus a margin) or 90 °C
        ("cpu_temp".to_string(), mk(0.0, 10.0, 5.0, 300.0)),
        ("gpu_temp".to_string(), mk(0.0, 10.0, 5.0, 300.0)),
        ("ram_pct".to_string(), mk(92.0, 30.0, 5.0, 600.0)),
        ("swap_pct".to_string(), mk(80.0, 30.0, 10.0, 600.0)),
        ("cpu_high".to_string(), mk(95.0, 60.0, 10.0, 900.0)),
        ("net_lost".to_string(), mk(1.0, 15.0, 0.0, 120.0)),
    ])
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl Engine {
    pub fn new() -> Self {
        Engine { rules: default_rules(), state: HashMap::new() }
    }

    /// Apply a JSON config {"cpu_temp": {"enabled":true,"threshold":90,...}, ...}.
    /// The document describes all customised rules: everything else is back to its default, so an
    /// earlier "all off" cannot outlive the setting that caused it.
    pub fn configure(&mut self, cfg: &Value) {
        self.rules = default_rules();
        if let Some(obj) = cfg.as_object() {
            for (name, v) in obj {
                if let Some(r) = self.rules.get_mut(name) {
                    if let Some(b) = v["enabled"].as_bool() {
                        r.enabled = b;
                    }
                    if let Some(x) = v["threshold"].as_f64() {
                        r.threshold = x;
                    }
                    if let Some(x) = v["duration_s"].as_f64() {
                        r.duration_s = x.max(0.0);
                    }
                    if let Some(x) = v["hysteresis"].as_f64() {
                        r.hysteresis = x.max(0.0);
                    }
                    if let Some(x) = v["cooldown_s"].as_f64() {
                        r.cooldown_s = x.max(0.0);
                    }
                }
            }
        }
    }

    pub fn rules_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        for (k, r) in &self.rules {
            m.insert(k.clone(), json!({ "enabled": r.enabled, "threshold": r.threshold, "duration_s": r.duration_s, "hysteresis": r.hysteresis, "cooldown_s": r.cooldown_s }));
        }
        Value::Object(m)
    }

    /// Default limit: the sensor's own max/crit value minus a margin, else 90.
    pub fn derive_temp_limit(sensor_limit: Option<f64>) -> f64 {
        match sensor_limit {
            Some(l) if l > 40.0 => l - 10.0,
            _ => 90.0,
        }
    }

    pub fn feed(&mut self, inp: &Inputs, now: f64) -> Vec<Alert> {
        struct Check<'a> {
            name: &'a str,
            sampled: bool,
            value: Option<f64>,
            derived: f64,
            title: &'a str,
            unit: &'a str,
        }
        let mut out = Vec::new();
        let checks = [
            Check { name: "cpu_temp", sampled: inp.sampled.cpu, value: inp.cpu_temp, derived: Self::derive_temp_limit(inp.cpu_temp_default), title: "CPU is running hot", unit: "°C" },
            Check { name: "gpu_temp", sampled: inp.sampled.gpu, value: inp.gpu_temp, derived: Self::derive_temp_limit(inp.gpu_temp_default), title: "GPU is running hot", unit: "°C" },
            Check { name: "ram_pct", sampled: inp.sampled.ram, value: inp.ram_pct, derived: f64::NAN, title: "Memory is almost full", unit: "%" },
            Check { name: "swap_pct", sampled: inp.sampled.ram, value: inp.swap_pct, derived: f64::NAN, title: "Swap is filling up", unit: "%" },
            Check { name: "cpu_high", sampled: inp.sampled.cpu, value: inp.cpu_usage, derived: f64::NAN, title: "CPU has been busy for a long time", unit: "%" },
            Check { name: "net_lost", sampled: inp.sampled.net, value: inp.net_connected.map(|c| if c { 0.0 } else { 1.0 }), derived: f64::NAN, title: "Network connection lost", unit: "" },
        ];
        for Check { name, sampled, value, derived, title, unit } in checks {
            let Some(rule) = self.rules.get(name).cloned() else { continue };
            let st = self.state.entry(name.to_string()).or_default();
            if !rule.enabled {
                *st = State::default();
                continue;
            }
            if !sampled {
                continue;
            }
            let Some(v) = value else {
                st.above_since = None;
                continue;
            };
            let threshold = if rule.threshold > 0.0 { rule.threshold } else if derived.is_finite() { derived } else { 90.0 };
            if v >= threshold {
                let since = *st.above_since.get_or_insert(now);
                let cooled = st.last_fired.is_none_or(|t| now - t >= rule.cooldown_s);
                if !st.active && now - since >= rule.duration_s && cooled {
                    st.active = true;
                    st.last_fired = Some(now);
                    let body = if name == "net_lost" {
                        "No network connection for a while.".to_string()
                    } else {
                        format!("{:.0}{} (limit {:.0}{})", v, unit, threshold, unit)
                    };
                    out.push(Alert { rule: name.to_string(), title: title.to_string(), body, value: v, threshold, severity: if name.ends_with("temp") { "critical" } else { "warning" } });
                }
            } else {
                st.above_since = None;
                if v < threshold - rule.hysteresis {
                    st.active = false;
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inp(t: f64) -> Inputs {
        Inputs { cpu_temp: Some(t), cpu_temp_default: Some(100.0), ..Default::default() }
    }

    #[test]
    fn fires_after_duration_once() {
        let mut e = Engine::new();
        assert!(e.feed(&inp(95.0), 0.0).is_empty());
        assert!(e.feed(&inp(95.0), 5.0).is_empty());
        let a = e.feed(&inp(95.0), 10.0);
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].rule, "cpu_temp");
        assert_eq!(a[0].threshold, 90.0); // sensor crit 100 − 10
        assert!(e.feed(&inp(95.0), 20.0).is_empty(), "no spam while active");
    }

    #[test]
    fn hysteresis_and_cooldown() {
        let mut e = Engine::new();
        e.feed(&inp(95.0), 0.0);
        assert_eq!(e.feed(&inp(95.0), 10.0).len(), 1);
        // dips but not below threshold − hysteresis (85): still active
        e.feed(&inp(88.0), 20.0);
        e.feed(&inp(95.0), 30.0);
        assert!(e.feed(&inp(95.0), 45.0).is_empty());
        // clears below 85, re-arms, but cooldown (300 s) still blocks
        e.feed(&inp(70.0), 50.0);
        e.feed(&inp(95.0), 60.0);
        assert!(e.feed(&inp(95.0), 75.0).is_empty());
        // after the cooldown it fires again
        assert_eq!(e.feed(&inp(95.0), 400.0).len(), 1);
        assert!(e.feed(&inp(95.0), 420.0).is_empty());
    }

    #[test]
    fn disabled_rule_is_silent() {
        let mut e = Engine::new();
        e.configure(&json!({"cpu_temp": {"enabled": false}}));
        e.feed(&inp(99.0), 0.0);
        assert!(e.feed(&inp(99.0), 100.0).is_empty());
    }

    #[test]
    fn rules_return_to_their_defaults_when_no_longer_customised() {
        let mut e = Engine::new();
        e.configure(&json!({"cpu_temp": {"enabled": false}, "ram_pct": {"threshold": 50.0}}));
        assert!(!e.rules["cpu_temp"].enabled);
        assert_eq!(e.rules["ram_pct"].threshold, 50.0);
        // Alerts switched back on with nothing customised.
        e.configure(&Value::Null);
        assert!(e.rules["cpu_temp"].enabled);
        assert_eq!(e.rules["ram_pct"].threshold, 92.0);
        e.configure(&json!({}));
        assert!(e.rules.values().all(|r| r.enabled));
    }

    #[test]
    fn explicit_threshold_and_missing_sensor() {
        let mut e = Engine::new();
        e.configure(&json!({"ram_pct": {"threshold": 50.0, "duration_s": 0.0}}));
        let a = e.feed(&Inputs { ram_pct: Some(60.0), ..Default::default() }, 0.0);
        assert_eq!(a.len(), 1);
        // missing value resets the timer without firing
        assert!(e.feed(&Inputs::default(), 1.0).is_empty());
    }

    #[test]
    fn network_lost() {
        let mut e = Engine::new();
        let i = Inputs { net_connected: Some(false), ..Default::default() };
        e.feed(&i, 0.0);
        assert_eq!(e.feed(&i, 16.0).len(), 1);
    }

    #[test]
    fn temp_limit_default() {
        assert_eq!(Engine::derive_temp_limit(None), 90.0);
        assert_eq!(Engine::derive_temp_limit(Some(95.0)), 85.0);
        assert_eq!(Engine::derive_temp_limit(Some(0.0)), 90.0);
    }

    #[test]
    fn unsampled_topics_do_not_reset_pending_alerts() {
        let mut e = Engine::new();
        let ram_only = Inputs {
            sampled: SampledTopics { cpu: false, ram: true, gpu: false, net: false },
            ram_pct: Some(96.0),
            ..Default::default()
        };
        let cpu_only = Inputs {
            sampled: SampledTopics { cpu: true, ram: false, gpu: false, net: false },
            cpu_usage: Some(15.0),
            ..Default::default()
        };
        assert!(e.feed(&ram_only, 0.0).is_empty());
        // Interleaved CPU ticks where RAM was not sampled must not wipe RAM's above_since timer.
        assert!(e.feed(&cpu_only, 5.0).is_empty());
        assert!(e.feed(&ram_only, 15.0).is_empty());
        assert!(e.feed(&cpu_only, 20.0).is_empty());
        let fired = e.feed(&ram_only, 30.0);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].rule, "ram_pct");
    }
}
