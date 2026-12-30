pub mod keystore;
pub mod stream_logic;

#[cfg(feature = "app")]
mod tauri_app;

#[cfg(feature = "app")]
pub mod share_target;

#[cfg(feature = "app")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri_app::run()
}
