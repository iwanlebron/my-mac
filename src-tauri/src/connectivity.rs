use futures_util::future::join_all;
use serde::Serialize;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize)]
pub struct EndpointProbe {
    pub name: String,
    pub category: String,
    pub url: String,
    pub reachable: bool,
    pub latency_ms: Option<u64>,
    pub status_code: Option<u16>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConnectivityReport {
    pub exit_ip: Option<String>,
    pub exit_location: Option<String>,
    pub exit_isp: Option<String>,
    pub probes: Vec<EndpointProbe>,
}

#[tauri::command]
pub async fn run_connectivity_diagnostics() -> ConnectivityReport {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::limited(3))
        .user_agent("MyMacPulse/0.1")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let targets: Vec<(&str, &str, &str)> = vec![
        ("GitHub", "Git", "https://github.com"),
        ("GitHub API", "Git", "https://api.github.com"),
        ("Homebrew", "包管理", "https://formulae.brew.sh"),
        ("Docker Hub", "容器", "https://registry-1.docker.io/v2/"),
        ("npm Registry", "包管理", "https://registry.npmjs.org/-/ping"),
        ("Crates.io", "包管理", "https://index.crates.io/config.json"),
        ("Go Proxy", "包管理", "https://proxy.golang.org"),
        ("OpenAI / Codex", "AI", "https://chatgpt.com"),
    ];

    let probe_futs = targets.into_iter().map(|(name, category, url)| {
        let c = client.clone();
        async move {
            let t0 = Instant::now();
            match c.head(url).send().await {
                Ok(resp) => {
                    let ms = t0.elapsed().as_millis() as u64;
                    let code = resp.status().as_u16();
                    // Note: Docker Registry returns 401 when unauthenticated, which means reachable!
                    EndpointProbe {
                        name: name.to_string(),
                        category: category.to_string(),
                        url: url.to_string(),
                        reachable: code < 500,
                        latency_ms: Some(ms),
                        status_code: Some(code),
                        error: if code >= 500 {
                            Some(format!("HTTP {code}"))
                        } else {
                            None
                        },
                    }
                }
                Err(e) => EndpointProbe {
                    name: name.to_string(),
                    category: category.to_string(),
                    url: url.to_string(),
                    reachable: false,
                    latency_ms: None,
                    status_code: None,
                    error: Some(if e.is_timeout() {
                        "连接超时".to_string()
                    } else {
                        "无法连接".to_string()
                    }),
                },
            }
        }
    });

    let meta_fut = async {
        let resp = tokio::time::timeout(
            Duration::from_secs(3),
            client.get("https://speed.cloudflare.com/meta").send(),
        )
        .await;
        if let Ok(Ok(r)) = resp {
            if let Ok(val) = r.json::<serde_json::Value>().await {
                let ip = val
                    .get("clientIp")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let city = val.get("city").and_then(|v| v.as_str()).unwrap_or("");
                let country = val.get("country").and_then(|v| v.as_str()).unwrap_or("");
                let loc = match (city.is_empty(), country.is_empty()) {
                    (false, false) => Some(format!("{city}, {country}")),
                    (true, false) => Some(country.to_string()),
                    _ => None,
                };
                let isp = val
                    .get("asOrganization")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                return (ip, loc, isp);
            }
        }
        (None, None, None)
    };

    let (probes, (exit_ip, exit_location, exit_isp)) = tokio::join!(join_all(probe_futs), meta_fut);

    ConnectivityReport {
        exit_ip,
        exit_location,
        exit_isp,
        probes,
    }
}
