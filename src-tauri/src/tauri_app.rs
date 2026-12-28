use crate::keystore::{clear_key as remove_key_file, read_key, write_key};
use crate::stream_logic::{error_message, pump, StreamEvent};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::{Manager, State};

const DEFAULT_BASE_URL: &str = "https://openrouter.ai/api/v1";

pub struct AppState {
    client: reqwest::Client,
    base_url: String,
    key_path: PathBuf,
    cancels: Mutex<HashMap<u32, Arc<AtomicBool>>>,
}

impl AppState {
    fn new(key_path: PathBuf) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .build()
            .expect("http client");
        Self {
            client,
            base_url: DEFAULT_BASE_URL.to_string(),
            key_path,
            cancels: Mutex::new(HashMap::new()),
        }
    }

    fn key(&self) -> Result<String, String> {
        read_key(&self.key_path).ok_or_else(|| "no API key saved".to_string())
    }

    fn request(&self, method: reqwest::Method, path: &str, key: &str) -> reqwest::RequestBuilder {
        self.client
            .request(method, format!("{}{}", self.base_url, path))
            .bearer_auth(key)
            .header("X-OpenRouter-Title", "OpenRouter Mobile")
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
    write_key(&state.key_path, key).map_err(|e| format!("save key failed: {e}"))
}

#[tauri::command]
fn clear_key(state: State<AppState>) -> Result<(), String> {
    remove_key_file(&state.key_path).map_err(|e| format!("clear key failed: {e}"))
}

async fn get_json(state: &AppState, path: &str) -> Result<Value, String> {
    let key = state.key()?;
    let resp = state
        .request(reqwest::Method::GET, path, &key)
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
    serde_json::from_str(&body).map_err(|_| "invalid upstream response".to_string())
}

#[tauri::command]
async fn models(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let v = get_json(&state, "/models").await?;
    Ok(openrouter_mobile::openrouter::trim_models(&v))
}

#[tauri::command]
async fn key_info(state: State<'_, AppState>) -> Result<Value, String> {
    let v = get_json(&state, "/key").await?;
    Ok(openrouter_mobile::openrouter::trim_key(&v))
}

#[tauri::command]
async fn chat(
    state: State<'_, AppState>,
    model: String,
    messages: Vec<Value>,
    temperature: Option<f64>,
    max_tokens: Option<u32>,
    stream_id: u32,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    let key = state.key()?;
    let mut body = json!({"model": model, "messages": messages, "stream": true});
    if let Some(t) = temperature {
        body["temperature"] = json!(t);
    }
    if let Some(m) = max_tokens {
        body["max_tokens"] = json!(m);
    }
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .cancels
        .lock()
        .unwrap()
        .insert(stream_id, cancel.clone());
    let result = chat_stream(&state, &key, &body, &cancel, on_event).await;
    state.cancels.lock().unwrap().remove(&stream_id);
    result
}

async fn chat_stream(
    state: &AppState,
    key: &str,
    body: &Value,
    cancel: &AtomicBool,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    let resp = state
        .request(reqwest::Method::POST, "/chat/completions", key)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("upstream request failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        return Err(error_message(status, &text));
    }
    let chunks = resp.bytes_stream().map(|r| {
        r.map(|b| b.to_vec())
            .map_err(|e| format!("upstream read failed: {e}"))
    });
    pump(chunks, cancel, |ev| on_event.send(ev).map_err(|e| e.to_string())).await
}

#[tauri::command]
fn cancel_chat(state: State<AppState>, stream_id: u32) {
    if let Some(flag) = state.cancels.lock().unwrap().get(&stream_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let key_path = app.path().app_config_dir()?.join("key");
            app.manage(AppState::new(key_path));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            has_key,
            save_key,
            clear_key,
            models,
            key_info,
            chat,
            cancel_chat
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
