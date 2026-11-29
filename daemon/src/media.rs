//! MPRIS: the most recently active player, album art and transport controls.

use crate::net_fetch;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use zbus::OwnedVariant;
use zbus::Connection;

const PREFIX: &str = "org.mpris.MediaPlayer2.";
const PATH: &str = "/org/mpris/MediaPlayer2";
const PLAYER: &str = "org.mpris.MediaPlayer2.Player";
/// A player that does not answer within this time (frozen app, stopped process) is skipped for this poll.
const PLAYER_WAIT: Duration = Duration::from_millis(900);

#[derive(Default)]
pub struct Media {
    /// When each player last started playing: the most recent one is shown.
    last_playing: HashMap<String, Instant>,
    /// Players that were playing at the previous poll.
    was_playing: HashSet<String>,
    last_state: Option<Value>,
    last_position: Option<(i64, Instant)>,
}

async fn list_players(conn: &Connection) -> Vec<String> {
    let Ok(dbus) = zbus::fdo::DBusProxy::new(conn).await else { return vec![] };
    let Ok(Ok(names)) = tokio::time::timeout(Duration::from_secs(1), dbus.list_names()).await else { return vec![] };
    names.into_iter().map(|n| n.to_string()).filter(|n| n.starts_with(PREFIX)).collect()
}

/// The player to show: the one that started playing most recently; while none plays, the last shown
/// one if it is paused, else any paused one. A player that is still shown wins a tie.
fn pick_player<'a>(states: &'a [Value], last_playing: &HashMap<String, Instant>, shown: Option<&str>) -> Option<&'a Value> {
    states
        .iter()
        .filter(|s| s["status"] == "Playing")
        .max_by_key(|s| {
            let n = s["player"].as_str().unwrap_or("");
            (last_playing.get(n).copied(), shown == Some(n))
        })
        .or_else(|| {
            states
                .iter()
                .find(|s| shown.is_some() && s["player"].as_str() == shown && s["status"] == "Paused")
                .or_else(|| states.iter().find(|s| s["status"] == "Paused"))
        })
}

fn s_of(v: &OwnedVariant) -> Option<String> {
    String::try_from(v.clone()).ok()
}

async fn player_state(conn: &Connection, name: &str) -> Option<Value> {
    let props = zbus::fdo::PropertiesProxy::builder(conn).destination(name.to_owned()).path(PATH).build().await.ok()?;
    let all = props.get_all(zbus::names::InterfaceName::try_from(PLAYER).ok()?).await.ok()?;
    let status = all.get("PlaybackStatus").and_then(s_of).unwrap_or_else(|| "Stopped".into());
    let md: HashMap<String, OwnedVariant> = all.get("Metadata").and_then(|v| HashMap::<String, OwnedVariant>::try_from(v.clone()).ok()).unwrap_or_default();
    let title = md.get("xesam:title").and_then(s_of).unwrap_or_default();
    let artist = md
        .get("xesam:artist")
        .and_then(|v| Vec::<String>::try_from(v.clone()).ok())
        .map(|a| a.join(", "))
        .or_else(|| md.get("xesam:artist").and_then(s_of))
        .unwrap_or_default();
    let album = md.get("xesam:album").and_then(s_of).unwrap_or_default();
    let art_url = md.get("mpris:artUrl").and_then(s_of);
    let num = |v: &OwnedVariant| i64::try_from(v.clone()).ok().or_else(|| u64::try_from(v.clone()).ok().map(|n| n as i64));
    let length = md.get("mpris:length").and_then(num);
    let position = all.get("Position").and_then(num);
    let b = |k: &str| all.get(k).and_then(|v| bool::try_from(v.clone()).ok()).unwrap_or(false);
    let identity = match zbus::Proxy::new(conn, name.to_owned(), PATH, "org.mpris.MediaPlayer2").await {
        Ok(p) => p.get_property::<OwnedVariant>("Identity").await.ok().and_then(|v| s_of(&v)),
        Err(_) => None,
    };
    Some(json!({
        "player": name, "identity": identity, "status": status, "title": title, "artist": artist, "album": album,
        "length_us": length, "position_us": position, "art_url": art_url,
        "can_next": b("CanGoNext"), "can_prev": b("CanGoPrevious"), "can_play_pause": b("CanPause") || b("CanPlay") || b("CanControl"),
    }))
}

impl Media {
    /// Remember when a player *started* playing: it is stamped when it was not playing at the previous poll.
    fn note_playing(&mut self, states: &[Value], now: Instant) {
        let playing: HashSet<String> = states.iter().filter(|s| s["status"] == "Playing").filter_map(|s| s["player"].as_str().map(String::from)).collect();
        for n in &playing {
            if !self.was_playing.contains(n) || !self.last_playing.contains_key(n) {
                self.last_playing.insert(n.clone(), now);
            }
        }
        self.was_playing = playing;
    }

    /// Poll all players and pick the one to show. Returns (state, changed-since-last-call).
    pub async fn poll(&mut self, conn: &Connection, fetch_remote_art: bool) -> (Value, bool) {
        let names = list_players(conn).await;
        let now = Instant::now();
        let mut states: Vec<Value> = Vec::new();
        for n in &names {
            if let Ok(Some(s)) = tokio::time::timeout(PLAYER_WAIT, player_state(conn, n)).await {
                states.push(s);
            }
        }
        self.note_playing(&states, now);
        self.last_playing.retain(|k, _| names.contains(k));
        let shown = self.last_state.as_ref().and_then(|l| l["player"].as_str().map(String::from));
        let pick = pick_player(&states, &self.last_playing, shown.as_deref()).cloned();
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
            Some(l) => [
                "present", "player", "identity", "status", "title", "artist", "album", "art_path", "length_us",
                "can_next", "can_prev", "can_play_pause",
            ]
            .iter()
            .any(|k| l[*k] != state[*k]),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn st(player: &str, status: &str) -> Value {
        json!({ "player": player, "status": status })
    }

    /// Two players that both play must not take turns being shown: the one that started last stays.
    #[test]
    fn two_playing_players_do_not_flip() {
        let mut m = Media::default();
        let t0 = Instant::now();
        let mut shown: Option<String> = None;
        let mut picks = Vec::new();
        for poll in 0..6u64 {
            let states = vec![st("a", "Playing"), st("b", "Playing")];
            m.note_playing(&states, t0 + Duration::from_secs(poll));
            let p = pick_player(&states, &m.last_playing, shown.as_deref()).unwrap()["player"].as_str().unwrap().to_string();
            shown = Some(p.clone());
            picks.push(p);
        }
        assert!(picks.windows(2).all(|w| w[0] == w[1]), "flipped: {picks:?}");
    }

    #[test]
    fn the_player_that_started_last_wins() {
        let mut m = Media::default();
        let t0 = Instant::now();
        m.note_playing(&[st("a", "Playing"), st("b", "Paused")], t0);
        m.note_playing(&[st("a", "Playing"), st("b", "Playing")], t0 + Duration::from_secs(5));
        let states = vec![st("a", "Playing"), st("b", "Playing")];
        assert_eq!(pick_player(&states, &m.last_playing, Some("a")).unwrap()["player"], "b");
        // b pauses again: a is shown, and it keeps its original start time.
        m.note_playing(&[st("a", "Playing"), st("b", "Paused")], t0 + Duration::from_secs(8));
        let states = vec![st("a", "Playing"), st("b", "Paused")];
        assert_eq!(pick_player(&states, &m.last_playing, Some("b")).unwrap()["player"], "a");
    }

    #[test]
    fn paused_player_is_kept_while_nothing_plays() {
        let m = Media::default();
        let states = vec![st("a", "Paused"), st("b", "Paused")];
        assert_eq!(pick_player(&states, &m.last_playing, Some("b")).unwrap()["player"], "b");
        assert_eq!(pick_player(&states, &m.last_playing, None).unwrap()["player"], "a");
        assert!(pick_player(&[st("a", "Stopped")], &m.last_playing, None).is_none());
    }
}
