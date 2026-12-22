use serde::Serialize;
use std::ffi::CStr;
use std::net::Ipv4Addr;
use std::time::Instant;
use sysinfo::Networks;

#[derive(Debug, Clone, Serialize)]
pub struct NetworkMetrics {
    pub interface_name: String,
    pub local_ipv4: String,
    pub rx_bytes_per_sec: f64,
    pub tx_bytes_per_sec: f64,
    pub total_rx_bytes: u64,
    pub total_tx_bytes: u64,
}

fn detect_primary_interface() -> (String, String) {
    let mut best: Option<(String, String)> = None;
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) != 0 || ifap.is_null() {
            return ("en0".to_string(), "127.0.0.1".to_string());
        }
        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            if !ifa.ifa_addr.is_null() && (*ifa.ifa_addr).sa_family as i32 == libc::AF_INET {
                let name = CStr::from_ptr(ifa.ifa_name).to_string_lossy().into_owned();
                let addr_in = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                let ip = Ipv4Addr::from(u32::from_be(addr_in.sin_addr.s_addr));
                if !ip.is_loopback() && !ip.is_link_local() {
                    if name == "en0" {
                        best = Some((name, ip.to_string()));
                        break;
                    } else if best.is_none() || name.starts_with("en") {
                        best = Some((name, ip.to_string()));
                    }
                }
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ifap);
    }
    best.unwrap_or_else(|| ("en0".to_string(), "Offline".to_string()))
}

pub struct NetworkCollector {
    networks: Networks,
    last_ts: Instant,
    tick_count: u64,
    cached_iface: (String, String),
}

impl NetworkCollector {
    pub fn new() -> Self {
        let networks = Networks::new_with_refreshed_list();
        let cached_iface = detect_primary_interface();
        Self {
            networks,
            last_ts: Instant::now(),
            tick_count: 0,
            cached_iface,
        }
    }

    pub fn collect(&mut self) -> NetworkMetrics {
        self.networks.refresh(true);
        let now = Instant::now();
        let dt = now.duration_since(self.last_ts).as_secs_f64().max(0.05);
        self.last_ts = now;

        let mut delta_rx: u64 = 0;
        let mut delta_tx: u64 = 0;
        let mut total_rx: u64 = 0;
        let mut total_tx: u64 = 0;

        for (name, data) in &self.networks {
            if name.starts_with("lo") {
                continue;
            }
            delta_rx = delta_rx.saturating_add(data.received());
            delta_tx = delta_tx.saturating_add(data.transmitted());
            total_rx = total_rx.saturating_add(data.total_received());
            total_tx = total_tx.saturating_add(data.total_transmitted());
        }

        if self.tick_count % 5 == 0 {
            self.cached_iface = detect_primary_interface();
        }
        self.tick_count += 1;

        NetworkMetrics {
            interface_name: self.cached_iface.0.clone(),
            local_ipv4: self.cached_iface.1.clone(),
            rx_bytes_per_sec: delta_rx as f64 / dt,
            tx_bytes_per_sec: delta_tx as f64 / dt,
            total_rx_bytes: total_rx,
            total_tx_bytes: total_tx,
        }
    }
}
