//! Runtime configuration pushed by the extension through `SetConfig` (JSON).
//! The extension owns the settings (GSettings); the daemon keeps nothing on disk.

use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub enum PollMode {
    Normal,
    Auto,
    Custom(u32),
}

#[derive(Clone, Debug)]
pub struct Config {
    pub poll: PollMode,
    pub net_iface: String,
    pub ping_host: String,
    pub public_ip: bool,
    pub public_ip_url: String,
    pub usage_enabled: bool,
    pub usage_cycle_day: u32,
    pub media_enabled: bool,
    pub fetch_remote_art: bool,
    pub show_serials: bool,
    pub alerts: Value,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            poll: PollMode::Auto,
            net_iface: "auto".into(),
            ping_host: "1.1.1.1".into(),
            public_ip: false,
            public_ip_url: "https://api.ipify.org".into(),
            usage_enabled: true,
            usage_cycle_day: 1,
            media_enabled: true,
            fetch_remote_art: true,
            show_serials: false,
            alerts: Value::Null,
        }
    }
}

impl Config {
    /// Merge a partial JSON document into the config; unknown keys are ignored.
    pub fn apply(&mut self, v: &Value) {
        if let Some(mode) = v["poll_mode"].as_str() {
            let prev_custom = match self.poll {
                PollMode::Custom(ms) => ms as u64,
                _ => 1000,
            };
            self.poll = match mode {
                "normal" => PollMode::Normal,
                "custom" => PollMode::Custom(v["poll_custom_ms"].as_u64().unwrap_or(prev_custom).clamp(250, 60_000) as u32),
                _ => PollMode::Auto,
            };
        }
        if let (PollMode::Custom(_), Some(ms)) = (&self.poll, v["poll_custom_ms"].as_u64()) {
            self.poll = PollMode::Custom(ms.clamp(250, 60_000) as u32);
        }
        if let Some(s) = v["net_iface"].as_str() {
            self.net_iface = s.to_string();
        }
        if let Some(s) = v["ping_host"].as_str()
            && !s.trim().is_empty() {
                self.ping_host = s.trim().to_string();
            }
        if let Some(b) = v["public_ip"].as_bool() {
            self.public_ip = b;
        }
        if let Some(s) = v["public_ip_url"].as_str()
            && s.starts_with("https://") {
                self.public_ip_url = s.to_string();
            }
        if let Some(b) = v["usage_enabled"].as_bool() {
            self.usage_enabled = b;
        }
        if let Some(n) = v["usage_cycle_day"].as_u64() {
            self.usage_cycle_day = (n as u32).clamp(1, 28);
        }
        if let Some(b) = v["media_enabled"].as_bool() {
            self.media_enabled = b;
        }
        if let Some(b) = v["fetch_remote_art"].as_bool() {
            self.fetch_remote_art = b;
        }
        if let Some(b) = v["show_serials"].as_bool() {
            self.show_serials = b;
        }
        if !v["alerts"].is_null() {
            self.alerts = v["alerts"].clone();
        }
    }

    /// Effective interval for a subscription's requested interval.
    pub fn effective_interval_ms(&self, requested: u32, on_battery: bool) -> u32 {
        let r = requested.clamp(250, 60_000);
        match self.poll {
            PollMode::Normal => r,
            PollMode::Custom(ms) => ms,
            PollMode::Auto => {
                if on_battery {
                    r.max(3000)
                } else {
                    r
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn apply_and_clamp() {
        let mut c = Config::default();
        c.apply(&json!({"poll_mode": "custom", "poll_custom_ms": 10, "usage_cycle_day": 40, "public_ip": true, "public_ip_url": "http://insecure"}));
        assert_eq!(c.poll, PollMode::Custom(250));
        assert_eq!(c.usage_cycle_day, 28);
        assert!(c.public_ip);
        assert_eq!(c.public_ip_url, "https://api.ipify.org", "plain http lookup is refused");
    }

    #[test]
    fn battery_saver() {
        let c = Config::default();
        assert_eq!(c.effective_interval_ms(1000, false), 1000);
        assert_eq!(c.effective_interval_ms(1000, true), 3000);
        let mut n = Config::default();
        n.apply(&json!({"poll_mode": "normal"}));
        assert_eq!(n.effective_interval_ms(1000, true), 1000);
    }
}
