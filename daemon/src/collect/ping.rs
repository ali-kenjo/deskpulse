//! Latency probes: unprivileged ICMP (ping socket) with TCP-connect fallback.

use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

fn checksum(data: &[u8]) -> u16 {
    let mut sum: u32 = 0;
    for c in data.chunks(2) {
        let w = if c.len() == 2 { u16::from_be_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], 0]) };
        sum += w as u32;
    }
    while sum >> 16 != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    !(sum as u16)
}

/// ICMP echo over a SOCK_DGRAM ping socket (needs net.ipv4.ping_group_range to include our gid).
pub fn icmp_rtt_ms(ip: std::net::Ipv4Addr, timeout: Duration) -> Option<f64> {
    unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, libc::IPPROTO_ICMP);
        if fd < 0 {
            return None;
        }
        let tv = libc::timeval { tv_sec: timeout.as_secs() as _, tv_usec: timeout.subsec_micros() as _ };
        libc::setsockopt(fd, libc::SOL_SOCKET, libc::SO_RCVTIMEO, &tv as *const _ as *const _, std::mem::size_of::<libc::timeval>() as u32);
        let mut pkt = [0u8; 16];
        pkt[0] = 8; // echo request
        pkt[6] = 0;
        pkt[7] = 1; // sequence
        pkt[8..].copy_from_slice(b"deskpuls");
        let ck = checksum(&pkt);
        pkt[2..4].copy_from_slice(&ck.to_be_bytes());
        let mut sa: libc::sockaddr_in = std::mem::zeroed();
        sa.sin_family = libc::AF_INET as _;
        sa.sin_addr.s_addr = u32::from_ne_bytes(ip.octets());
        let t0 = Instant::now();
        let sent = libc::sendto(fd, pkt.as_ptr() as *const _, pkt.len(), 0, &sa as *const _ as *const _, std::mem::size_of::<libc::sockaddr_in>() as u32);
        if sent < 0 {
            libc::close(fd);
            return None;
        }
        let mut buf = [0u8; 128];
        let deadline = t0 + timeout;
        let mut out = None;
        while Instant::now() < deadline {
            let n = libc::recv(fd, buf.as_mut_ptr() as *mut _, buf.len(), 0);
            if n < 0 {
                break;
            }
            if n >= 8 && buf[0] == 0 {
                out = Some(t0.elapsed().as_secs_f64() * 1000.0);
                break;
            }
        }
        libc::close(fd);
        out
    }
}

pub fn tcp_rtt_ms(addr: SocketAddr, timeout: Duration) -> Option<f64> {
    let t0 = Instant::now();
    let _s = TcpStream::connect_timeout(&addr, timeout).ok()?;
    Some(t0.elapsed().as_secs_f64() * 1000.0)
}

/// Measure one host: ICMPv4 when allowed, otherwise TCP connect (IPv4 or IPv6) to 443/80/53.
/// Returns (milliseconds, method). Bounded by an overall time budget so unreachable multi-IP hosts never pile up threads.
pub fn probe(host: &str, timeout: Duration) -> Option<(f64, &'static str)> {
    let deadline = Instant::now() + timeout.saturating_mul(3);
    let addrs: Vec<SocketAddr> = (host, 443).to_socket_addrs().ok()?.collect();
    let v4 = addrs.iter().find_map(|a| match a.ip() {
        std::net::IpAddr::V4(v) => Some(v),
        _ => None,
    });
    if let Some(ip) = v4
        && let Some(ms) = icmp_rtt_ms(ip, timeout) {
            return Some((ms, "icmp"));
        }
    // Try at most one IPv4 and one IPv6 address within the overall deadline.
    let mut targets: Vec<std::net::IpAddr> = Vec::with_capacity(2);
    if let Some(ip) = v4 {
        targets.push(std::net::IpAddr::V4(ip));
    }
    if let Some(ip6) = addrs.iter().find_map(|a| match a.ip() {
        std::net::IpAddr::V6(v) => Some(v),
        _ => None,
    }) {
        targets.push(std::net::IpAddr::V6(ip6));
    }
    for port in [443u16, 80, 53] {
        for ip in &targets {
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return None;
            }
            let sa = SocketAddr::new(*ip, port);
            if let Some(ms) = tcp_rtt_ms(sa, timeout.min(rem)) {
                return Some((ms, "tcp"));
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checksum_known() {
        // An all-zero buffer has checksum 0xffff.
        assert_eq!(checksum(&[0u8; 8]), 0xffff);
    }
}
