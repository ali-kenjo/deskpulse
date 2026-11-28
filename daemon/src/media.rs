//! MPRIS: the most recently active player, album art and transport controls.

use crate::net_fetch;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Instant;
use zbus::zvariant::OwnedValue;
use zbus::Connection;

const PREFIX: &str = "org.mpris.MediaPlayer2.";
const PATH: &str = "/org/mpris/MediaPlayer2";
const PLAYER: &str = "org.mpris.MediaPlayer2.Player";

#[derive(Default)]
pub struct Media {
    last_playing: HashMap<String, Instant>,
    last_state: Option<Value>,
    last_position: Option<(i64, Instant)>,
}

async fn list_players(conn: &Connection) -> Vec<String> {
    let Ok(dbus) = zbus::fdo::DBusProxy::new(conn).await else { return vec![] };
    let Ok(names) = dbus.list_names().await else { return vec![] };
    names.into_iter().map(|n| n.to_string()).filter(|n| n.starts_with(PREFIX)).collect()
}

fn s_of(v: &OwnedValue) -> Option<String> {
    String::try_from(v.clone()).ok()
}

async fn player_state(conn: &Connection, name: &str) -> Option<Value> {
    let props = zbus::fdo::PropertiesProxy::builder(conn).destination(name.to_owned()).path(PATH).build().await.ok()?;
    let all = props.get_all(zbus::names::InterfaceName::try_from(PLAYER).ok()?.into()).await.ok()?;
    let status = all.get("PlaybackStatus").and_then(s_of).unwrap_or_else(|| "Stopped".into());
    let md: HashMap<String, OwnedValue> = all.get("Metadata").and_then(|v| HashMap::<String, OwnedValue>::try_from(v.clone()).ok()).unwrap_or_default();
    let title = md.get("xesam:title").and_then(s_of).unwrap_or_default();
    let artist = md
        .get("xesam:artist")
        .and_then(|v| Vec::<String>::try_from(v.clone()).ok())
        .map(|a| a.join(", "))
        .or_else(|| md.get("xesam:artist").and_then(s_of))
        .unwrap_or_default();
    let album = md.get("xesam:album").and_then(s_of).unwrap_or_default();
    let art_url = md.get("mpris:artUrl").and_then(s_of);
    let num = |v: &OwnedValue| i64::try_from(v.clone()).ok().or_else(|| u64::try_from(v.clone()).ok().map(|n| n as i64));
    let length = md.get("mpris:length").and_then(num);
    let position = all.get("Position").and_then(num);
    let b = |k: &str| all.get(k).and_then(|v| bool::try_from(v.clone()).ok()).unwrap_or(false);
    let identity = match zbus::Proxy::new(conn, name.to_owned(), PATH, "org.mpris.MediaPlayer2").await {
        Ok(p) => p.get_property::<OwnedValue>("Identity").await.ok().and_then(|v| s_of(&v)),
        Err(_) => None,
    };
    Some(json!({
        "player": name, "identity": identity, "status": status, "title": title, "artist": artist, "album": album,
        "length_us": length, "position_us": position, "art_url": art_url,
        "can_next": b("CanGoNext"), "can_prev": b("CanGoPrevious"), "can_play_pause": b("CanPause") || b("CanPlay") || b("CanControl"),
    }))
}

impl Media {
    /// Poll all players and pick the one to show. Returns (state, changed-since-last-call).
    pub async fn poll(&mut self, conn: &Connection, fetch_remote_art: bool) -> (Value, bool) {
        let names = list_players(conn).await;
        let now = Instant::now();
        let mut states: Vec<Value> = Vec::new();
        for n in &names {
            if let Some(s) = player_state(conn, n).await {
                if s["status"] == "Playing" {
                    // A player that just started playing becomes the most recent one.
                    let was = self.last_state.as_ref().map_or(false, |l| l["player"] == *n && l["status"] == "Playing");
                    if !was || !self.last_playing.contains_key(n) {
                        self.last_playing.insert(n.clone(), now);
                    }
                }
                states.push(s);
            }
        }
        self.last_playing.retain(|k, _| names.contains(k));
        let pick = states
            .iter()
            .filter(|s| s["status"] == "Playing")
            .max_by_key(|s| self.last_playing.get(s["player"].as_str().unwrap_or("")).copied())
            .or_else(|| {
                // Nobody plays: stay on the last shown player if it is still there and paused.
                let last = self.last_state.as_ref().and_then(|l| l["player"].as_str().map(String::from));
                states.iter().find(|s| Some(s["player"].as_str().unwrap_or("").to_string()) == last && s["status"] == "Paused")
                    .or_else(|| states.iter().find(|s| s["status"] == "Paused"))
            })
            .cloned();
        let mut state = match pick {
            Some(mut s) => {
                // Album art: file:// in place, https:// fetched into the cache.
                let art = s["art_url"].as_str().map(String::from);
                let path = match art {
                    Some(u) => {
                        let u2 = u.clone();
                        tokio::task::spawn_blocking(move || net_fetch::resolve_art(&u2, fetch_remote_art)).await.ok().flatten()
                    }
                    None => None,
                };
                s["art_path"] = json!(path.map(|p| p.to_string_lossy().into_owned()));
                s["present"] = json!(true);
                s
            }
            None => json!({ "present": false }),
        };
        // Position drift detection: re-emit only when status/metadata change or a seek happens.
        let pos = state["position_us"].as_i64();
        let mut changed = match &self.last_state {
            None => true,
            Some(l) => ["present", "player", "status", "title", "artist", "album", "art_path", "length_us"].iter().any(|k| l[*k] != state[*k]),
        };
        if let (Some(p), Some((lp, t))) = (pos, self.last_position) {
            let playing = state["status"] == "Playing";
            let expected = lp + if playing { t.elapsed().as_micros() as i64 } else { 0 };
            if (p - expected).abs() > 1_500_000 {
                changed = true;
            }
        }
        if changed {
            self.last_position = pos.map(|p| (p, Instant::now()));
        }
        state["position_us"] = json!(pos);
        self.last_state = Some(state.clone());
        (state, changed)
    }
}

/// player: bus name or "" for the active one. action: play_pause|play|pause|next|previous|stop
pub async fn control(conn: &Connection, player: &str, action: &str) -> zbus::Result<()> {
    let name = if player.is_empty() {
        list_players(conn).await.into_iter().next().ok_or_else(|| zbus::Error::Failure("no media player".into()))?
    } else if player.starts_with(PREFIX) {
        player.to_string()
    } else {
        return Err(zbus::Error::Failure("invalid player name".into()));
    };
    let method = match action {
        "play_pause" => "PlayPause",
        "play" => "Play",
        "pause" => "Pause",
        "next" => "Next",
        "previous" => "Previous",
        "stop" => "Stop",
        _ => return Err(zbus::Error::Failure(format!("unknown action {action}"))),
    };
    let p = zbus::Proxy::new(conn, name, PATH, PLAYER).await?;
    p.call_method(method, &()).await?;
    Ok(())
}
