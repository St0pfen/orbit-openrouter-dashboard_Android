use crate::keystore::{clear_key as remove_key_file, read_key, validate_key, write_key};
use crate::stream_logic::{error_message, pump, CancelToken, StreamEvent};
use futures_util::StreamExt;
use openrouter_mobile::http_error::format_http_error;
use openrouter_mobile::openrouter::{
    base64_encode, chat_request_body, endpoint_path, image_request_body, speech_request_body,
    transcription_request_body, trim_activity, trim_credits, trim_endpoints, trim_generation,
    trim_image_models, trim_images, trim_key, trim_keys, trim_models, trim_presets,
    trim_video_models, trim_video_status, trim_video_submit, video_request_body, video_status_path,
    web_search_tools, ChatOptions,
};
use openrouter_mobile::{REQUEST_TIMEOUT, STREAM_HANDSHAKE_TIMEOUT};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{Manager, State};

const DEFAULT_BASE_URL: &str = "https://openrouter.ai/api/v1";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub struct AppState {
    /// JSON requests, bounded by REQUEST_TIMEOUT.
    client: reqwest::Client,
    /// SSE chat streams: no total timeout, handshake bounded at send().
    stream_client: reqwest::Client,
    /// Video status polls: never follow redirects.
    poll_client: reqwest::Client,
    base_url: String,
    key_path: PathBuf,
    mgmt_key_path: PathBuf,
    cancels: Mutex<HashMap<u32, Arc<CancelToken>>>,
}

impl AppState {
    fn new(key_path: PathBuf, mgmt_key_path: PathBuf) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .build()
            .expect("http client");
        let stream_client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .expect("http client");
        let poll_client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("http client");
        Self {
            client,
            stream_client,
            poll_client,
            base_url: DEFAULT_BASE_URL.to_string(),
            key_path,
            mgmt_key_path,
            cancels: Mutex::new(HashMap::new()),
        }
    }

    fn key(&self) -> Result<String, String> {
        read_key(&self.key_path).ok_or_else(|| "no API key saved".to_string())
    }

    fn request(&self, method: reqwest::Method, path: &str, key: &str) -> reqwest::RequestBuilder {
        Self::request_with(&self.client, &self.base_url, method, path, key)
    }

    fn request_with(
        client: &reqwest::Client,
        base_url: &str,
        method: reqwest::Method,
        path: &str,
        key: &str,
    ) -> reqwest::RequestBuilder {
        client
            .request(method, format!("{}{}", base_url, path))
            .bearer_auth(key)
            .header("X-OpenRouter-Title", "Orbit")
            .header("X-OpenRouter-App-Visibility", "hidden")
    }
}

#[tauri::command]
fn has_key(state: State<AppState>) -> bool {
    read_key(&state.key_path).is_some()
}

#[tauri::command]
fn save_key(state: State<AppState>, key: String) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("empty API key".to_string());
    }
    validate_key(key).map_err(|e| format!("invalid API key: {e}"))?;
    write_key(&state.key_path, key).map_err(|e| format!("save key failed: {e}"))
}

#[tauri::command]
fn clear_key(state: State<AppState>) -> Result<(), String> {
    remove_key_file(&state.key_path).map_err(|e| format!("clear key failed: {e}"))
}

async fn get_json_with_key(
    state: &AppState,
    path: &str,
    key: &str,
) -> Result<Value, String> {
    let resp = state
        .request(reqwest::Method::GET, path, key)
        .send()
        .await
        .map_err(|e| format!("upstream request failed: {e}"))?;
    let status = resp.status();
    let retry_after = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let body = resp
        .text()
        .await
        .map_err(|e| format!("upstream read failed: {e}"))?;
    if !status.is_success() {
        return Err(format_http_error(
            status.as_u16(),
            retry_after.as_deref(),
            &body,
        ));
    }
    serde_json::from_str(&body).map_err(|_| "invalid upstream response".to_string())
}

async fn get_json(state: &AppState, path: &str) -> Result<Value, String> {
    let key = state.key()?;
    get_json_with_key(state, path, &key).await
}

/// GET an upstream JSON document on the no-redirect poll client.
async fn get_json_no_redirect(state: &AppState, path: &str, key: &str) -> Result<Value, String> {
    let resp = AppState::request_with(
        &state.poll_client,
        &state.base_url,
        reqwest::Method::GET,
        path,
        key,
    )
    .send()
    .await
    .map_err(|e| format!("upstream request failed: {e}"))?;
    let status = resp.status();
    let retry_after = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let body = resp
        .text()
        .await
        .map_err(|e| format!("upstream read failed: {e}"))?;
    if !status.is_success() {
        return Err(format_http_error(
            status.as_u16(),
            retry_after.as_deref(),
            &body,
        ));
    }
    serde_json::from_str(&body).map_err(|_| "invalid upstream response".to_string())
}

async fn post_json_with_key(
    state: &AppState,
    path: &str,
    key: &str,
    body: &Value,
) -> Result<Value, String> {
    let resp = state
        .request(reqwest::Method::POST, path, key)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("upstream request failed: {e}"))?;
    let status = resp.status();
    let retry_after = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let text = resp
        .text()
        .await
        .map_err(|e| format!("upstream read failed: {e}"))?;
    if !status.is_success() {
        return Err(format_http_error(
            status.as_u16(),
            retry_after.as_deref(),
            &text,
        ));
    }
    serde_json::from_str(&text).map_err(|_| "invalid upstream response".to_string())
}

fn encode_query(v: &str) -> String {
    v.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[tauri::command]
async fn models(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let v = get_json(&state, "/models").await?;
    Ok(trim_models(&v))
}

#[tauri::command]
async fn endpoints(state: State<'_, AppState>, model: String) -> Result<Value, String> {
    let path = endpoint_path(&model).ok_or_else(|| "invalid model id".to_string())?;
    let v = get_json(&state, &path).await?;
    Ok(trim_endpoints(&v))
}

#[tauri::command]
async fn key_info(state: State<'_, AppState>) -> Result<Value, String> {
    let v = get_json(&state, "/key").await?;
    Ok(trim_key(&v))
}

#[tauri::command]
async fn credits(state: State<'_, AppState>) -> Result<Value, String> {
    // Prefer the separate management key when stored; fall back to the API key.
    let (key, is_mgmt) = match read_key(&state.mgmt_key_path) {
        Some(k) => (k, true),
        None => (state.key()?, false),
    };
    let resp = state
        .request(reqwest::Method::GET, "/credits", &key)
        .send()
        .await
        .map_err(|e| format!("upstream request failed: {e}"))?;
    let status = resp.status();
    let retry_after = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let body = resp
        .text()
        .await
        .map_err(|e| format!("upstream read failed: {e}"))?;
    if !status.is_success() {
        if status.as_u16() == 403 && !is_mgmt {
            return Err("credits require admin/management key".to_string());
        }
        return Err(format_http_error(
            status.as_u16(),
            retry_after.as_deref(),
            &body,
        ));
    }
    let v: Value =
        serde_json::from_str(&body).map_err(|_| "invalid upstream response".to_string())?;
    Ok(trim_credits(&v))
}

#[tauri::command]
async fn activity(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let mgmt = read_key(&state.mgmt_key_path).ok_or_else(|| "no management key".to_string())?;
    let v = get_json_with_key(&state, "/activity", &mgmt).await?;
    Ok(trim_activity(&v))
}

#[tauri::command]
async fn generation(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let path = format!("/generation?id={}", encode_query(&id));
    let v = get_json(&state, &path).await?;
    Ok(trim_generation(&v))
}


#[tauri::command]
async fn transcribe(
    state: State<'_, AppState>,
    audio: String,
    model: Option<String>,
) -> Result<Value, String> {
    let key = state.key()?;
    let body = transcription_request_body(&audio, model.as_deref())
        .ok_or_else(|| "invalid audio data".to_string())?;
    let resp = state
        .request(reqwest::Method::POST, "/audio/transcriptions", &key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("upstream request failed: {e}"))?;
    let status = resp.status();
    let retry_after = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let text = resp
        .text()
        .await
        .map_err(|e| format!("upstream read failed: {e}"))?;
    if !status.is_success() {
        return Err(format_http_error(status.as_u16(), retry_after.as_deref(), &text));
    }
    let v: Value =
        serde_json::from_str(&text).map_err(|_| "invalid upstream response".to_string())?;
    let mut out = json!({"text": v["text"].as_str().unwrap_or("")});
    if !v["usage"].is_null() {
        out["usage"] = v["usage"].clone();
    }
    Ok(out)
}

#[tauri::command]
async fn speak(
    state: State<'_, AppState>,
    input: String,
    model: Option<String>,
    voice: Option<String>,
) -> Result<Value, String> {
    let key = state.key()?;
    let body = speech_request_body(&input, model.as_deref(), voice.as_deref())
        .ok_or_else(|| "empty input".to_string())?;
    let resp = state
        .request(reqwest::Method::POST, "/audio/speech", &key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("upstream request failed: {e}"))?;
    let status = resp.status();
    let retry_after = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mpeg")
        .to_string();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("upstream read failed: {e}"))?;
    if !status.is_success() {
        let text = String::from_utf8_lossy(&bytes);
        return Err(format_http_error(status.as_u16(), retry_after.as_deref(), &text));
    }
    Ok(json!({
        "audio_base64": base64_encode(&bytes),
        "content_type": content_type,
    }))
}

#[tauri::command]
async fn image_models(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let v = get_json(&state, "/images/models").await?;
    Ok(trim_image_models(&v))
}

#[tauri::command]
async fn generate_image(
    state: State<'_, AppState>,
    model: String,
    prompt: String,
    references: Option<Vec<String>>,
) -> Result<Value, String> {
    let key = state.key()?;
    let references = references.unwrap_or_default();
    let body = image_request_body(&model, &prompt, &references)
        .ok_or_else(|| "model and prompt are required".to_string())?;
    let v = post_json_with_key(&state, "/images", &key, &body).await?;
    Ok(json!({"images": trim_images(&v)}))
}

#[tauri::command]
async fn video_models(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let v = get_json(&state, "/videos/models").await?;
    Ok(trim_video_models(&v))
}

#[tauri::command]
async fn generate_video(
    state: State<'_, AppState>,
    model: String,
    prompt: String,
) -> Result<Value, String> {
    let key = state.key()?;
    let body = video_request_body(&model, &prompt)
        .ok_or_else(|| "model and prompt are required".to_string())?;
    let v = post_json_with_key(&state, "/videos", &key, &body).await?;
    Ok(trim_video_submit(&v))
}

#[tauri::command]
async fn video_status(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let key = state.key()?;
    let path = video_status_path(&id).ok_or_else(|| "invalid video id".to_string())?;
    let v = get_json_no_redirect(&state, &path, &key).await?;
    Ok(trim_video_status(&v))
}

#[tauri::command]
async fn generation_feedback(
    state: State<'_, AppState>,
    id: String,
    rating: String,
) -> Result<Value, String> {
    if rating != "up" && rating != "down" {
        return Err("invalid rating".to_string());
    }
    if id.trim().is_empty() {
        return Err("invalid generation id".to_string());
    }
    let mgmt = read_key(&state.mgmt_key_path).ok_or_else(|| "no management key".to_string())?;
    let path = format!("/generation/{}/feedback", encode_query(&id));
    post_json_with_key(&state, &path, &mgmt, &json!({ "rating": rating })).await
}

#[tauri::command]
async fn presets(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let mgmt = read_key(&state.mgmt_key_path).ok_or_else(|| "no management key".to_string())?;
    let v = get_json_with_key(&state, "/presets", &mgmt).await?;
    Ok(trim_presets(&v))
}

#[tauri::command]
async fn save_preset(
    state: State<'_, AppState>,
    name: String,
    model: String,
    params: Option<Value>,
) -> Result<Value, String> {
    let mgmt = read_key(&state.mgmt_key_path).ok_or_else(|| "no management key".to_string())?;
    let name = name.trim();
    let model = model.trim();
    if name.is_empty() || model.is_empty() {
        return Err("preset name and model are required".to_string());
    }
    let mut body = serde_json::Map::new();
    body.insert("name".into(), json!(name));
    body.insert("model".into(), json!(model));
    if let Some(p) = params {
        for field in ["temperature", "top_p", "max_completion_tokens", "seed"] {
            if let Some(x) = p.get(field).and_then(Value::as_f64) {
                body.insert(field.into(), json!(x));
            }
        }
        if let Some(re) = p.get("reasoning_effort").and_then(Value::as_str) {
            let re = re.trim().to_lowercase();
            if ["low", "medium", "high"].contains(&re.as_str()) {
                body.insert("reasoning_effort".into(), json!(re));
            }
        }
    }
    post_json_with_key(&state, "/presets", &mgmt, &Value::Object(body)).await
}

#[tauri::command]
async fn keys(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let mgmt = read_key(&state.mgmt_key_path).ok_or_else(|| "no management key".to_string())?;
    let v = get_json_with_key(&state, "/keys", &mgmt).await?;
    Ok(trim_keys(&v))
}

#[tauri::command]
fn has_mgmt_key(state: State<AppState>) -> bool {
    read_key(&state.mgmt_key_path).is_some()
}

#[tauri::command]
async fn save_mgmt_key(state: State<'_, AppState>, key: String) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("empty management key".to_string());
    }
    validate_key(key).map_err(|e| format!("invalid management key: {e}"))?;
    // Validate against GET /key: it must report is_management_key true.
    let resp = state
        .request(reqwest::Method::GET, "/key", key)
        .send()
        .await
        .map_err(|e| format!("upstream request failed: {e}"))?;
    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("upstream read failed: {e}"))?;
    if !status.is_success() {
        return Err(error_message(status.as_u16(), &body));
    }
    let v: Value =
        serde_json::from_str(&body).map_err(|_| "invalid upstream response".to_string())?;
    if v["data"]["is_management_key"] != json!(true) {
        return Err("not a management key".to_string());
    }
    write_key(&state.mgmt_key_path, key).map_err(|e| format!("save management key failed: {e}"))
}

#[tauri::command]
async fn chat(
    state: State<'_, AppState>,
    model: String,
    messages: Vec<Value>,
    temperature: Option<f64>,
    max_completion_tokens: Option<u32>,
    // Legacy alias for older frontends; forwarded as max_completion_tokens.
    max_tokens: Option<u32>,
    session_id: Option<String>,
    top_p: Option<f64>,
    seed: Option<i64>,
    reasoning_effort: Option<String>,
    tools: Option<Value>,
    provider: Option<Value>,
    web_search: Option<bool>,
    stream_id: u32,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    let key = state.key()?;
    let tools = tools
        .filter(|t| !t.is_null())
        .or_else(|| (web_search == Some(true)).then(web_search_tools));
    let opts = ChatOptions {
        temperature,
        max_completion_tokens: max_completion_tokens.or(max_tokens),
        top_p,
        seed,
        reasoning_effort,
        session_id,
        tools,
        provider,
    };
    let body = chat_request_body(&model, &messages, &opts);
    let cancel = Arc::new(CancelToken::new());
    state
        .cancels
        .lock()
        .unwrap()
        .insert(stream_id, cancel.clone());
    let _guard = CancelGuard {
        cancels: &state.cancels,
        stream_id,
    };
    chat_stream(&state, &key, &body, &cancel, on_event).await
}

/// Removes the stream's cancel token when the chat command returns, even on
/// early return or task cancellation.
struct CancelGuard<'a> {
    cancels: &'a Mutex<HashMap<u32, Arc<CancelToken>>>,
    stream_id: u32,
}

impl Drop for CancelGuard<'_> {
    fn drop(&mut self) {
        self.cancels.lock().unwrap().remove(&self.stream_id);
    }
}

async fn chat_stream(
    state: &AppState,
    key: &str,
    body: &Value,
    cancel: &CancelToken,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    let resp = tokio::time::timeout(
        STREAM_HANDSHAKE_TIMEOUT,
        AppState::request_with(
            &state.stream_client,
            &state.base_url,
            reqwest::Method::POST,
            "/chat/completions",
            key,
        )
        .json(body)
        .send(),
    )
    .await
    .map_err(|_| "upstream request timed out".to_string())?
    .map_err(|e| format!("upstream request failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let retry_after = resp
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let text = resp.text().await.unwrap_or_default();
        return Err(format_http_error(status, retry_after.as_deref(), &text));
    }
    let chunks = resp.bytes_stream().map(|r| {
        r.map(|b| b.to_vec())
            .map_err(|e| format!("upstream read failed: {e}"))
    });
    pump(chunks, cancel, |ev| on_event.send(ev).map_err(|e| e.to_string())).await
}

#[tauri::command]
fn cancel_chat(state: State<AppState>, stream_id: u32) {
    if let Some(token) = state.cancels.lock().unwrap().get(&stream_id) {
        token.cancel();
    }
}

/// Bridge to the Kotlin `ShortcutPlugin` on Android. On other targets the
/// commands are inert so the web UI can call them unconditionally.
#[cfg(target_os = "android")]
struct ShortcutBridge(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(not(target_os = "android"))]
struct ShortcutBridge;

#[tauri::command]
fn get_pending_shortcut(bridge: State<ShortcutBridge>) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        let res: Value = bridge
            .0
            .run_mobile_plugin("getPendingShortcut", json!({}))
            .map_err(|e| e.to_string())?;
        Ok(res.get("target").and_then(Value::as_str).map(str::to_string))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = &*bridge;
        Ok(None)
    }
}

#[tauri::command]
fn clear_shortcut(bridge: State<ShortcutBridge>) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let _: Value = bridge
            .0
            .run_mobile_plugin("clearShortcut", json!({}))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = &*bridge;
        Ok(())
    }
}

#[tauri::command]
fn update_tile_state(
    bridge: State<ShortcutBridge>,
    snapshot_json: String,
) -> Result<(), String> {
    let parsed: Value =
        serde_json::from_str(&snapshot_json).map_err(|_| "invalid tile snapshot".to_string())?;
    if !parsed.is_object() {
        return Err("invalid tile snapshot".to_string());
    }
    let canonical = parsed.to_string();
    #[cfg(target_os = "android")]
    {
        let _: Value = bridge
            .0
            .run_mobile_plugin("updateTileState", json!({ "snapshotJson": canonical }))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (&*bridge, canonical);
        Ok(())
    }
}

/// Only the bundled app origin may navigate; external links and arbitrary URLs
/// are blocked (no opener plugin is bundled). `withGlobalTauri` stays enabled
/// because web/app.js relies on `window.__TAURI__`; strict CSP plus this
/// navigation guard narrow the exposure instead of an ES-module refactor.
fn is_allowed_navigation(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    }
}

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("navigation-guard")
                .on_navigation(|_webview, url| is_allowed_navigation(url))
                .build(),
        )
        .plugin(crate::share_target::plugin());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("orbit-shortcuts")
            .setup(|app, api| {
                let handle = api
                    .register_android_plugin("de.st0pfen.openroutermobile", "ShortcutPlugin")
                    .map_err(|e| e.to_string())?;
                app.manage(ShortcutBridge(handle));
                Ok(())
            })
            .build(),
    );
    builder
        .setup(|app| {
            let dir = app.path().app_config_dir()?;
            app.manage(AppState::new(dir.join("key"), dir.join("mgmt_key")));
            #[cfg(not(target_os = "android"))]
            app.manage(ShortcutBridge);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            has_key,
            save_key,
            clear_key,
            models,
            endpoints,
            key_info,
            credits,
            activity,
            generation,
            generation_feedback,
            presets,
            save_preset,
            keys,
            has_mgmt_key,
            save_mgmt_key,
            chat,
            cancel_chat,
            transcribe,
            speak,
            image_models,
            generate_image,
            video_models,
            generate_video,
            video_status,
            crate::share_target::take_pending_share,
            get_pending_shortcut,
            clear_shortcut,
            update_tile_state
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
