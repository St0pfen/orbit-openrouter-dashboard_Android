//! Android share target bridge.
//!
//! Kotlin stores ACTION_SEND text and cache file names in SharedPreferences.
//! The webview pulls them through `take_pending_share`; this module validates
//! the file names, reads the cached images from the app cache directory and
//! returns them as data URLs. On non-Android targets the command is a no-op.

use serde::{Deserialize, Serialize};
use tauri::State;

pub const SHARE_EVENT: &str = "share-target://share";
pub const MAX_SHARE_IMAGE_BYTES: usize = 15 * 1024 * 1024;
pub const MAX_SHARE_IMAGES: usize = 4;

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct SharePayload {
    pub text: String,
    pub images: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
struct NativeShare {
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    images: Vec<String>,
}

#[cfg(target_os = "android")]
pub struct ShareBridge {
    pub(crate) handle: tauri::plugin::PluginHandle<tauri::Wry>,
}

#[cfg(not(target_os = "android"))]
pub struct ShareBridge;

/// File names from Kotlin must stay a single path component so the command can
/// never read outside the app's shared cache directory.
pub fn is_safe_share_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
}

pub fn sniff_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        "image/png"
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "application/octet-stream"
    }
}

pub fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn read_shared_image(dir: &std::path::Path, name: &str) -> Option<String> {
    if !is_safe_share_name(name) {
        return None;
    }
    let path = dir.join(name);
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_SHARE_IMAGE_BYTES as u64 {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    let mime = sniff_image_mime(&bytes);
    if !mime.starts_with("image/") {
        return None;
    }
    Some(format!("data:{mime};base64,{}", base64_encode(&bytes)))
}

#[cfg(target_os = "android")]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use serde::Serialize;
    use tauri::ipc::{Channel, InvokeResponseBody};
    use tauri::plugin::Builder;
    use tauri::{Emitter, Manager};

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SetEventHandlerArgs {
        handler: Channel,
    }

    Builder::<tauri::Wry>::new("share-target")
        .setup(|app, api| {
            let handle = api
                .register_android_plugin("de.st0pfen.openroutermobile", "ShareTargetPlugin")?;
            let app_handle = app.clone();
            let handler = Channel::new(move |_event: InvokeResponseBody| {
                let _ = app_handle.emit(SHARE_EVENT, ());
                Ok(())
            });
            handle.run_mobile_plugin::<()>("setEventHandler", SetEventHandlerArgs { handler })?;
            app.manage(ShareBridge { handle });
            Ok(())
        })
        .build()
}

#[cfg(not(target_os = "android"))]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::plugin::Builder;
    use tauri::Manager;

    Builder::<tauri::Wry>::new("share-target")
        .setup(|app, _api| {
            app.manage(ShareBridge);
            Ok(())
        })
        .build()
}

#[tauri::command]
pub fn take_pending_share(
    app: tauri::AppHandle,
    state: State<'_, ShareBridge>,
) -> Result<Option<SharePayload>, String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;

        let native: NativeShare = state
            .handle
            .run_mobile_plugin("takePendingShare", ())
            .map_err(|e| format!("take pending share failed: {e}"))?;
        let text = native.text.unwrap_or_default().trim().to_string();
        let mut images = Vec::new();
        if !native.images.is_empty() {
            let dir = app
                .path()
                .app_cache_dir()
                .map_err(|e| format!("cache dir failed: {e}"))?
                .join("shared");
            for name in native.images.into_iter().take(MAX_SHARE_IMAGES) {
                if let Some(url) = read_shared_image(&dir, &name) {
                    images.push(url);
                }
            }
        }
        if text.is_empty() && images.is_empty() {
            Ok(None)
        } else {
            Ok(Some(SharePayload { text, images }))
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (&app, &state);
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-share-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn base64_matches_rfc4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(&[0xfb, 0xff, 0xbf]), "+/+/");
    }

    #[test]
    fn base64_handles_long_input() {
        let bytes: Vec<u8> = (0..=255u8).cycle().take(1000).collect();
        let encoded = base64_encode(&bytes);
        assert_eq!(encoded.len(), 1336);
        assert!(encoded.ends_with("==") || encoded.ends_with('='));
    }

    #[test]
    fn safe_share_name_rejects_traversal() {
        assert!(is_safe_share_name("share-abc.img"));
        assert!(!is_safe_share_name(""));
        assert!(!is_safe_share_name("."));
        assert!(!is_safe_share_name(".."));
        assert!(!is_safe_share_name("../secret"));
        assert!(!is_safe_share_name("a/b.img"));
        assert!(!is_safe_share_name("a\\b.img"));
    }

    #[test]
    fn sniff_detects_common_image_formats() {
        assert_eq!(sniff_image_mime(b"\x89PNG\r\n\x1a\nrest"), "image/png");
        assert_eq!(sniff_image_mime(b"\xff\xd8\xff\xe0rest"), "image/jpeg");
        assert_eq!(sniff_image_mime(b"GIF89arest"), "image/gif");
        assert_eq!(sniff_image_mime(b"RIFF\x00\x00\x00\x00WEBPVP8 "), "image/webp");
        assert_eq!(sniff_image_mime(b"plain text"), "application/octet-stream");
    }

    #[test]
    fn read_shared_image_builds_data_url_and_skips_bad_files() {
        let dir = temp_dir("read");
        let png = b"\x89PNG\r\n\x1a\npayload";
        std::fs::write(dir.join("ok.img"), png).unwrap();
        std::fs::write(dir.join("text.img"), b"hello").unwrap();
        assert_eq!(
            read_shared_image(&dir, "ok.img").unwrap(),
            format!("data:image/png;base64,{}", base64_encode(png))
        );
        assert_eq!(read_shared_image(&dir, "text.img"), None);
        assert_eq!(read_shared_image(&dir, "missing.img"), None);
        assert_eq!(read_shared_image(&dir, "../ok.img"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
