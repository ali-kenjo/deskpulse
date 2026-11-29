//! Daily/monthly data-usage store (SQLite in ~/.local/state/deskpulse/).

use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Ymd(pub i32, pub u32, pub u32);

impl std::fmt::Display for Ymd {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:04}-{:02}-{:02}", self.0, self.1, self.2)
    }
}

impl Ymd {
    pub fn parse(s: &str) -> Option<Ymd> {
        let mut it = s.split('-');
        Some(Ymd(it.next()?.parse().ok()?, it.next()?.parse().ok()?, it.next()?.parse().ok()?))
    }
    /// Days since 1970-01-01 (proleptic Gregorian).
    pub fn days(&self) -> i64 {
        let (y, m, d) = (self.0 as i64, self.1 as i64, self.2 as i64);
        let y = if m <= 2 { y - 1 } else { y };
        let era = if y >= 0 { y } else { y - 399 } / 400;
        let yoe = y - era * 400;
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146097 + doe - 719468
    }
    pub fn from_days(z: i64) -> Ymd {
        let z = z + 719468;
        let era = if z >= 0 { z } else { z - 146096 } / 146097;
        let doe = z - era * 146097;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        Ymd((if m <= 2 { y + 1 } else { y }) as i32, m as u32, d as u32)
    }
}

pub fn local_today() -> Ymd {
    unsafe {
        let t = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        Ymd(tm.tm_year + 1900, tm.tm_mon as u32 + 1, tm.tm_mday as u32)
    }
}

/// First day of the billing cycle containing `today`, with a cycle start day 1..=28.
pub fn cycle_start(today: Ymd, start_day: u32) -> Ymd {
    let sd = start_day.clamp(1, 28);
    if today.2 >= sd {
        Ymd(today.0, today.1, sd)
    } else if today.1 == 1 {
        Ymd(today.0 - 1, 12, sd)
    } else {
        Ymd(today.0, today.1 - 1, sd)
    }
}

pub struct UsageStore {
    conn: Connection,
    last: HashMap<String, (u64, u64)>,
    pending: HashMap<(String, String), (u64, u64)>,
    boot_id: String,
}

fn boot_id() -> String {
    std::fs::read_to_string("/proc/sys/kernel/random/boot_id").map(|s| s.trim().to_string()).unwrap_or_default()
}

impl UsageStore {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        if let Some(p) = path.parent() {
            let _ = std::fs::create_dir_all(p);
        }
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    pub fn open_memory() -> rusqlite::Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> rusqlite::Result<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS usage(day TEXT NOT NULL, iface TEXT NOT NULL, rx INTEGER NOT NULL DEFAULT 0, tx INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, iface));
             CREATE TABLE IF NOT EXISTS counters(iface TEXT PRIMARY KEY, boot_id TEXT NOT NULL, rx INTEGER NOT NULL, tx INTEGER NOT NULL);",
        )?;
        let mut last = HashMap::new();
        let cur_boot = boot_id();
        {
            let mut st = conn.prepare("SELECT iface, boot_id, rx, tx FROM counters")?;
            let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))?;
            for r in rows.flatten() {
                // Counters from a previous boot are meaningless: after a reboot they restart from zero.
                if r.1 == cur_boot {
                    last.insert(r.0, (r.2 as u64, r.3 as u64));
                }
            }
        }
        Ok(UsageStore { conn, last, pending: HashMap::new(), boot_id: cur_boot })
    }

    /// Feed the current kernel counters of an interface. Handles reboots and counter resets.
    pub fn record(&mut self, iface: &str, rx: u64, tx: u64, day: Ymd) {
        let (drx, dtx) = match self.last.get(iface) {
            Some(&(prx, ptx)) => (if rx >= prx { rx - prx } else { rx }, if tx >= ptx { tx - ptx } else { tx }),
            // First sight in this boot: everything since boot belongs to usage we have not seen.
            None => (rx, tx),
        };
        self.last.insert(iface.to_string(), (rx, tx));
        if drx > 0 || dtx > 0 {
            let e = self.pending.entry((day.to_string(), iface.to_string())).or_insert((0, 0));
            e.0 += drx;
            e.1 += dtx;
        }
    }

    pub fn flush(&mut self) {
        let tx = match self.conn.transaction() {
            Ok(t) => t,
            Err(e) => {
                tracing::warn!("usage flush: {e}");
                return;
            }
        };
        for ((day, iface), (rx, txb)) in &self.pending {
            if let Err(e) = tx.execute(
                "INSERT INTO usage(day,iface,rx,tx) VALUES(?1,?2,?3,?4) ON CONFLICT(day,iface) DO UPDATE SET rx=rx+?3, tx=tx+?4",
                params![day, iface, *rx as i64, *txb as i64],
            ) {
                tracing::warn!("usage flush row: {e}");
                return;
            }
        }
        for (iface, (rx, txb)) in &self.last {
            if let Err(e) = tx.execute(
                "INSERT INTO counters(iface,boot_id,rx,tx) VALUES(?1,?2,?3,?4) ON CONFLICT(iface) DO UPDATE SET boot_id=?2, rx=?3, tx=?4",
                params![iface, self.boot_id, *rx as i64, *txb as i64],
            ) {
                tracing::warn!("usage flush counter: {e}");
                return;
            }
        }
        match tx.commit() {
            Ok(()) => self.pending.clear(),
            Err(e) => tracing::warn!("usage flush commit: {e}"),
        }
    }

    pub fn reset(&mut self) {
        self.pending.clear();
        let _ = self.conn.execute("DELETE FROM usage", []);
        // Persist current kernel counters so a daemon restart right after reset does not replay bytes since boot.
        self.flush();
    }

    /// Totals for a day range (inclusive), per interface, merged with unflushed deltas.
    fn range_totals(&self, from: Ymd, to: Ymd) -> HashMap<String, (u64, u64)> {
        let mut m: HashMap<String, (u64, u64)> = HashMap::new();
        if let Ok(mut st) = self.conn.prepare("SELECT iface, SUM(rx), SUM(tx) FROM usage WHERE day >= ?1 AND day <= ?2 GROUP BY iface")
            && let Ok(rows) = st.query_map(params![from.to_string(), to.to_string()], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))) {
                for (i, rx, tx) in rows.flatten() {
                    m.insert(i, (rx as u64, tx as u64));
                }
            }
        for ((d, i), v) in &self.pending {
            if *d >= from.to_string() && *d <= to.to_string() {
                let e = m.entry(i.clone()).or_insert((0, 0));
                e.0 += v.0;
                e.1 += v.1;
            }
        }
        m
    }

    /// Daily totals across all interfaces for a day range in one query, merged with pending deltas.
    fn daily_totals(&self, from: Ymd, to: Ymd) -> HashMap<String, (u64, u64)> {
        let mut m: HashMap<String, (u64, u64)> = HashMap::new();
        let (fs, ts) = (from.to_string(), to.to_string());
        if let Ok(mut st) = self.conn.prepare("SELECT day, SUM(rx), SUM(tx) FROM usage WHERE day >= ?1 AND day <= ?2 GROUP BY day")
            && let Ok(rows) = st.query_map(params![&fs, &ts], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))) {
                for (day, rx, tx) in rows.flatten() {
                    m.insert(day, (rx as u64, tx as u64));
                }
            }
        for ((d, _), v) in &self.pending {
            if *d >= fs && *d <= ts {
                let e = m.entry(d.clone()).or_insert((0, 0));
                e.0 += v.0;
                e.1 += v.1;
            }
        }
        m
    }

    pub fn report(&self, today: Ymd, start_day: u32) -> Value {
        let cs = cycle_start(today, start_day);
        let month = self.range_totals(cs, today);
        let day = self.range_totals(today, today);
        // Last 30 days, daily totals across interfaces in a single SQL query.
        let t0 = today.days();
        let from30 = Ymd::from_days(t0 - 29);
        let by_day = self.daily_totals(from30, today);
        let mut series = Vec::with_capacity(30);
        for i in (0..30).rev() {
            let d = Ymd::from_days(t0 - i).to_string();
            let tot = by_day.get(&d).copied().unwrap_or((0, 0));
            series.push(json!({ "day": d, "rx": tot.0, "tx": tot.1 }));
        }
        let sum = |m: &HashMap<String, (u64, u64)>| m.values().fold((0u64, 0u64), |a, v| (a.0 + v.0, a.1 + v.1));
        let per = |m: &HashMap<String, (u64, u64)>| {
            let mut v: Vec<Value> = m.iter().map(|(i, t)| json!({ "iface": i, "rx": t.0, "tx": t.1 })).collect();
            v.sort_by_key(|x| x["iface"].as_str().unwrap_or("").to_string());
            v
        };
        let (dt, mt) = (sum(&day), sum(&month));
        json!({
            "available": true,
            "today": { "rx": dt.0, "tx": dt.1, "interfaces": per(&day) },
            "cycle": { "start": cs.to_string(), "rx": mt.0, "tx": mt.1, "interfaces": per(&month) },
            "last30": series,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn day_math_roundtrip() {
        for d in [Ymd(2026, 11, 28), Ymd(2024, 2, 29), Ymd(1970, 1, 1), Ymd(2000, 12, 31)] {
            assert_eq!(Ymd::from_days(d.days()), d);
        }
        assert_eq!(Ymd(1970, 1, 2).days(), 1);
        assert_eq!(Ymd::from_days(Ymd(2026, 3, 1).days() - 1), Ymd(2026, 2, 28));
    }

    #[test]
    fn cycle_start_logic() {
        assert_eq!(cycle_start(Ymd(2026, 11, 28), 1), Ymd(2026, 11, 1));
        assert_eq!(cycle_start(Ymd(2026, 11, 3), 15), Ymd(2026, 10, 15));
        assert_eq!(cycle_start(Ymd(2026, 1, 3), 15), Ymd(2025, 12, 15));
    }

    #[test]
    fn counter_reset_and_totals() {
        let mut s = UsageStore::open_memory().unwrap();
        let d = Ymd(2026, 11, 28);
        s.record("wlo1", 1000, 500, d); // first sight: all counted
        s.record("wlo1", 3000, 700, d); // +2000 / +200
        s.record("wlo1", 100, 50, d); // reset: counted as 100 / 50
        s.flush();
        let r = s.report(d, 1);
        assert_eq!(r["available"], true);
        assert_eq!(r["today"]["rx"], 3100);
        assert_eq!(r["today"]["tx"], 750);
        // Totals persist across a flush and are merged with pending data.
        s.record("wlo1", 600, 80, d);
        assert_eq!(s.report(d, 1)["today"]["rx"], 3600);
    }

    #[test]
    fn reset_clears() {
        let mut s = UsageStore::open_memory().unwrap();
        s.record("eno1", 10, 10, Ymd(2026, 11, 28));
        s.flush();
        s.reset();
        assert_eq!(s.report(Ymd(2026, 11, 28), 1)["cycle"]["rx"], 0);
    }
}
