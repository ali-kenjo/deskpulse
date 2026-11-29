//! The only two outbound HTTP uses in the whole app: album art (URLs from media players) and
//! the optional public-IP lookup. Both can be switched off in settings.

use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

fn agent() -> &'static ureq::Agent {
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    AGENT.get_or_init(|| {
        ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(6)))
            .max_redirects(3)
            .user_agent("deskpulsed")
            .build()
            .into()
    })
}

fn fnv1a(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        // `get` is None when the two bytes cut a multi-byte character in half: that "%" is plain text.
        if b[i] == b'%'
            && let Some(hex) = s.get(i + 1..i + 3)
            && let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Resolve an `mpris:artUrl` to a local file. `file://` is used in place; `https://` is fetched
/// into the cache (only when `fetch_remote` is on).
pub fn resolve_art(url: &str, fetch_remote: bool) -> Option<PathBuf> {
    if let Some(rest) = url.strip_prefix("file://") {
        let path = rest.strip_prefix("localhost").filter(|p| p.starts_with('/')).unwrap_or(rest);
        let p = PathBuf::from(percent_decode(path));
        return p.is_file().then_some(p);
    }
    if !fetch_remote || !url.starts_with("https://") {
        return None;
    }
    let dir = crate::root::cache_dir().join("art");
    crate::root::ensure_dir(&dir);
    let file = dir.join(format!("{:016x}.img", fnv1a(url)));
    if file.is_file() {
        return Some(file);
    }
    let mut resp = agent().get(url).call().ok()?;
    let bytes = resp.body_mut().with_config().limit(6_000_000).read_to_vec().ok()?;
    if bytes.len() < 64 {
        return None;
    }
    let tmp = file.with_extension("part");
    std::fs::write(&tmp, &bytes).ok()?;
    std::fs::rename(&tmp, &file).ok()?;
    prune_cache(&dir, 60);
    Some(file)
}

/// Keep the art cache small: delete the oldest files beyond `keep`.
fn prune_cache(dir: &std::path::Path, keep: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = rd
        .flatten()
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    if files.len() <= keep {
        return;
    }
    files.sort();
    for (_, p) in files.iter().take(files.len() - keep) {
        let _ = std::fs::remove_file(p);
    }
}

pub fn public_ip(url: &str) -> Option<String> {
    if !url.starts_with("https://") {
        return None;
    }
    let mut resp = agent().get(url).call().ok()?;
    let text = resp.body_mut().with_config().limit(512).read_to_string().ok()?;
    let t = text.trim();
    t.parse::<std::net::IpAddr>().ok().map(|ip| ip.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode() {
        assert_eq!(percent_decode("/a%20b/c%2Fd"), "/a b/c/d");
        assert_eq!(percent_decode("plain"), "plain");
        assert_eq!(percent_decode("100%"), "100%");
        // A "%" in front of non-ASCII text is not an escape and must not panic.
        assert_eq!(percent_decode("/music/50%aé.png"), "/music/50%aé.png");
        assert_eq!(percent_decode("%é"), "%é");
        assert_eq!(percent_decode("a%2"), "a%2");
    }

    #[test]
    fn fetch_disabled_means_no_remote() {
        assert!(resolve_art("https://example.invalid/x.jpg", false).is_none());
        assert!(resolve_art("ftp://x/y", true).is_none());
        assert!(resolve_art("file:///definitely/not/here.png", true).is_none());
    }

    #[test]
    fn insecure_ip_lookup_refused() {
        assert!(public_ip("http://example.invalid").is_none());
    }
}
