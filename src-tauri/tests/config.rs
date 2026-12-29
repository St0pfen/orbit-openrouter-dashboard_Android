//! Regression guard: tauri only creates a webview for each entry in
//! `app.windows`; with an empty list the Android activity renders a blank
//! screen. The declared window must match the capability's window list.

use std::fs;
use std::path::PathBuf;

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn load_json(rel: &str) -> serde_json::Value {
    let path = manifest_dir().join(rel);
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
    serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("failed to parse {}: {e}", path.display()))
}

#[test]
fn app_config_declares_main_window_matching_capability() {
    let config = load_json("tauri.conf.json");
    let windows = config["app"]["windows"]
        .as_array()
        .expect("app.windows must be an array");
    assert!(!windows.is_empty(), "app.windows must not be empty");
    assert!(
        windows.iter().any(|w| w["label"] == "main"),
        "app.windows must contain an entry with label \"main\""
    );

    let capability = load_json("capabilities/default.json");
    let cap_windows = capability["windows"]
        .as_array()
        .expect("capability windows must be an array");
    assert!(
        cap_windows.iter().any(|w| w == "main"),
        "capability windows must include \"main\""
    );
}
