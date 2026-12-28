fn main() {
    // tauri-build needs the `cargo:dev` metadata emitted by the `tauri` crate,
    // so skip it for host-only tests that compile without the `app` feature.
    if std::env::var_os("CARGO_FEATURE_APP").is_some() {
        tauri_build::build();
    }
}
