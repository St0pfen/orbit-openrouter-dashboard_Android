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

fn cargo_package_version(rel: &str) -> String {
    let path = manifest_dir().join(rel);
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
    let mut in_package = false;
    for line in raw.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_package = line == "[package]";
            continue;
        }
        if in_package {
            if let Some(rest) = line.strip_prefix("version") {
                let rest = rest.trim_start();
                if let Some(rest) = rest.strip_prefix('=') {
                    return rest.trim().trim_matches('"').to_string();
                }
            }
        }
    }
    panic!("no version found in [package] of {}", path.display());
}

#[test]
fn versions_match_between_cargo_and_tauri_config() {
    let config = load_json("tauri.conf.json");
    let tauri_version = config["version"]
        .as_str()
        .expect("tauri.conf.json version must be a string");
    assert_eq!(
        cargo_package_version("Cargo.toml"),
        tauri_version,
        "src-tauri/Cargo.toml version must match tauri.conf.json"
    );
    assert_eq!(
        cargo_package_version("../Cargo.toml"),
        tauri_version,
        "root Cargo.toml version must match tauri.conf.json"
    );
}

#[test]
fn android_manifest_disables_backup() {
    let path = manifest_dir().join("gen/android/app/src/main/AndroidManifest.xml");
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
    assert!(
        raw.contains("android:allowBackup=\"false\""),
        "AndroidManifest must set android:allowBackup=\"false\""
    );
}

#[test]
fn app_config_has_non_empty_csp() {
    let config = load_json("tauri.conf.json");
    let csp = config["app"]["security"]["csp"]
        .as_str()
        .expect("app.security.csp must be a string");
    assert!(!csp.trim().is_empty(), "app.security.csp must not be empty");
}

#[test]
fn identifier_matches_gradle_application_id() {
    let config = load_json("tauri.conf.json");
    let identifier = config["identifier"]
        .as_str()
        .expect("tauri.conf.json identifier must be a string");
    let gradle_path = manifest_dir().join("gen/android/app/build.gradle.kts");
    let gradle = fs::read_to_string(&gradle_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", gradle_path.display()));
    let expected = format!("applicationId = \"{identifier}\"");
    assert!(
        gradle.contains(&expected),
        "build.gradle.kts must declare {expected}"
    );
}

#[test]
fn gradle_version_fallbacks_match_tauri_version() {
    let config = load_json("tauri.conf.json");
    let version = config["version"]
        .as_str()
        .expect("tauri.conf.json version must be a string");
    let gradle_path = manifest_dir().join("gen/android/app/build.gradle.kts");
    let gradle = fs::read_to_string(&gradle_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", gradle_path.display()));
    let name_fallback = format!("getProperty(\"tauri.android.versionName\", \"{version}\")");
    assert!(
        gradle.contains(&name_fallback),
        "build.gradle.kts versionName fallback must match tauri.conf.json ({version})"
    );
    assert!(
        gradle.contains("getProperty(\"tauri.android.versionCode\", \"1000\")"),
        "build.gradle.kts versionCode fallback must be 1000"
    );
}
