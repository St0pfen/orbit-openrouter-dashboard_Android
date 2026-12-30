use openrouter_mobile::{app, AppState};
use std::io::Read;
use std::path::PathBuf;

const DEFAULT_BASE_URL: &str = "https://openrouter.ai/api/v1";

#[tokio::main]
async fn main() {
    let api_key = match std::env::var("OPENROUTER_API_KEY") {
        Ok(k) if !k.trim().is_empty() => k.trim().to_string(),
        _ => {
            eprintln!("error: OPENROUTER_API_KEY is not set");
            std::process::exit(1);
        }
    };
    let base_url = std::env::var("OPENROUTER_BASE_URL")
        .unwrap_or_else(|_| DEFAULT_BASE_URL.to_string());
    let token = match std::env::var("APP_TOKEN") {
        Ok(t) if !t.is_empty() => t,
        _ => load_or_create_token(),
    };
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8791);

    let host = bind_host(
        std::env::var("HOST").ok().as_deref(),
        std::env::var("PREVIEW_LAN").ok().as_deref(),
    );
    let listener = match tokio::net::TcpListener::bind((host.as_str(), port)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("error: cannot bind {host}:{port}: {e}");
            std::process::exit(1);
        }
    };
    println!("openrouter-mobile listening on http://{host}:{port}");
    let mut state = AppState::new(api_key, base_url, token);
    if let Ok(k) = std::env::var("OPENROUTER_MANAGEMENT_KEY") {
        if !k.trim().is_empty() {
            state = state.with_management_key(k.trim());
        }
    }
    axum::serve(listener, app(state))
        .await
        .unwrap();
}

/// 32 hex chars, generated once into ~/.config/openrouter-mobile/token (0600).
fn load_or_create_token() -> String {
    let path = token_path();
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let existing = existing.trim().to_string();
        if existing.len() >= 16 {
            println!(
                "using access token from {} (set APP_TOKEN to override); token is not logged",
                path.display()
            );
            return existing;
        }
    }
    let mut buf = [0u8; 16];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut buf))
        .expect("read /dev/urandom");
    let token: String = buf.iter().map(|b| format!("{b:02x}")).collect();

    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).expect("create config dir");
    }
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&path)
        .expect("create token file");
    use std::io::Write;
    file.write_all(token.as_bytes()).expect("write token file");
    println!(
        "generated access token and stored it in {} (not logged); read it from that file or set APP_TOKEN",
        path.display()
    );
    token
}

/// Bind to loopback by default. Opt in to LAN exposure via `HOST=0.0.0.0`,
/// `HOST=...`, or `PREVIEW_LAN=1`/`true`/`yes` (binds 0.0.0.0).
fn bind_host(host: Option<&str>, preview_lan: Option<&str>) -> String {
    if let Some(h) = host {
        let h = h.trim();
        if !h.is_empty() {
            return h.to_string();
        }
    }
    if matches!(
        preview_lan.map(|v| v.trim().to_ascii_lowercase()).as_deref(),
        Some("1") | Some("true") | Some("yes")
    ) {
        return "0.0.0.0".to_string();
    }
    "127.0.0.1".to_string()
}

fn token_path() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home).join(".config/openrouter-mobile/token")
}

#[cfg(test)]
mod tests {
    use super::bind_host;

    #[test]
    fn bind_defaults_to_loopback() {
        assert_eq!(bind_host(None, None), "127.0.0.1");
        assert_eq!(bind_host(Some(""), Some("0")), "127.0.0.1");
        assert_eq!(bind_host(Some("   "), Some("no")), "127.0.0.1");
    }

    #[test]
    fn bind_opts_into_lan_via_host_or_preview_lan() {
        assert_eq!(bind_host(Some("0.0.0.0"), None), "0.0.0.0");
        assert_eq!(bind_host(Some("192.168.1.5"), None), "192.168.1.5");
        assert_eq!(bind_host(None, Some("1")), "0.0.0.0");
        assert_eq!(bind_host(None, Some("TRUE")), "0.0.0.0");
        assert_eq!(bind_host(None, Some("yes")), "0.0.0.0");
    }
}
