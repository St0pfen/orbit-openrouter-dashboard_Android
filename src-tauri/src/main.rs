#[cfg(feature = "app")]
fn main() {
    openrouter_mobile_app_lib::run()
}

// Host-side unit tests run with --no-default-features (no tauri, no glib).
#[cfg(not(feature = "app"))]
fn main() {}
