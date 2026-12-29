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

    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("error: cannot bind 0.0.0.0:{port}: {e}");
            std::process::exit(1);
        }
    };
    println!("openrouter-mobile listening on http://0.0.0.0:{port}");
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
            println!("access token: {existing}");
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
    println!("generated access token (stored in {}):", path.display());
    println!("access token: {token}");
    token
}

fn token_path() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home).join(".config/openrouter-mobile/token")
}
