use crate::http_error::format_http_error;
use crate::openrouter::{
    base64_encode, chat_request_body, endpoint_path, image_request_body, speech_request_body,
    transcription_request_body, trim_activity, trim_credits, trim_endpoints, trim_generation,
    trim_image_models, trim_images, trim_key, trim_keys, trim_models, trim_presets,
    trim_video_models, trim_video_status, trim_video_submit, video_request_body, video_status_path,
    web_search_tools, ChatOptions,
};
use crate::AppState;
use axum::body::Body;
use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, Query, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

const INDEX: &str = include_str!("../web/index.html");
const CSS: &str = include_str!("../web/style.css");
const JS: &str = include_str!("../web/app.js");
const LIB: &str = include_str!("../web/lib.js");
#[cfg(debug_assertions)]
const UITEST: &str = include_str!("../web/uitest.html");

/// Chat requests can carry base64-encoded image attachments.
pub const CHAT_BODY_LIMIT: usize = 16 * 1024 * 1024;
/// Upper bound for buffered upstream JSON GET responses.
pub const MAX_JSON_GET_BYTES: usize = 10 * 1024 * 1024;

const PREVIEW_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/models", get(models))
        .route("/endpoints", get(endpoints))
        .route("/key", get(key))
        .route("/credits", get(credits))
        .route("/activity", get(activity))
        .route("/generation", get(generation))
        .route("/generation/{id}/feedback", post(generation_feedback))
        .route("/presets", get(presets).post(create_preset))
        .route("/keys", get(keys))
        .route(
            "/chat",
            post(chat).layer(DefaultBodyLimit::max(CHAT_BODY_LIMIT)),
        )
        .route(
            "/transcribe",
            post(transcribe).layer(DefaultBodyLimit::max(CHAT_BODY_LIMIT)),
        )
        .route(
            "/speech",
            post(speech).layer(DefaultBodyLimit::max(CHAT_BODY_LIMIT)),
        )
        .route("/images/models", get(image_models))
        .route(
            "/images",
            post(generate_image).layer(DefaultBodyLimit::max(CHAT_BODY_LIMIT)),
        )
        .route("/videos/models", get(video_models))
        .route(
            "/videos",
            post(generate_video).layer(DefaultBodyLimit::max(CHAT_BODY_LIMIT)),
        )
        .route("/videos/{id}", get(video_status))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_token));
    let statics = Router::new()
        .route("/", get(index))
        .route("/style.css", get(css))
        .route("/app.js", get(js))
        .route("/lib.js", get(lib));
    // The UI test page is a development aid only; it is neither bundled into
    // release builds nor routed there.
    #[cfg(debug_assertions)]
    let statics = statics.route("/uitest.html", get(uitest));
    Router::new()
        .merge(statics)
        .nest("/api", api)
        .layer(middleware::from_fn(security_headers))
        .with_state(state)
}

/// Adds baseline browser security headers to every response.
async fn security_headers(req: Request, next: Next) -> Response {
    let mut resp = next.run(req).await;
    let h = resp.headers_mut();
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(PREVIEW_CSP),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

/// Length-checked constant-time byte comparison for access tokens.
fn tokens_equal(a: &str, b: &str) -> bool {
    let a = a.as_bytes();
    let b = b.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn require_token(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let ok = req
        .headers()
        .get("x-access-token")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|t| tokens_equal(t, &st.token));
    if !ok {
        return (StatusCode::UNAUTHORIZED, Json(json!({"error": "unauthorized"}))).into_response();
    }
    next.run(req).await
}

async fn index() -> Response {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], INDEX).into_response()
}

async fn css() -> Response {
    ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], CSS).into_response()
}

async fn js() -> Response {
    ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], JS).into_response()
}

async fn lib() -> Response {
    ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], LIB).into_response()
}

#[cfg(debug_assertions)]
async fn uitest() -> Response {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], UITEST).into_response()
}

fn passthrough_status(code: u16) -> StatusCode {
    StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY)
}

fn upstream_failed(e: reqwest::Error) -> Response {
    (StatusCode::BAD_GATEWAY, Json(json!({"error": format!("upstream request failed: {e}")})))
        .into_response()
}

fn upstream_too_large() -> Response {
    (
        StatusCode::BAD_GATEWAY,
        Json(json!({"error": format!(
            "upstream response too large (limit {MAX_JSON_GET_BYTES} bytes)"
        )})),
    )
        .into_response()
}

/// Normalizes an upstream error body: valid JSON objects pass through, anything
/// else (HTML/text/empty) becomes `{"error": ...}` with application/json.
fn upstream_error(status: StatusCode, retry_after: Option<String>, bytes: &[u8]) -> Response {
    if status == StatusCode::TOO_MANY_REQUESTS {
        let text = String::from_utf8_lossy(bytes);
        let msg = format_http_error(status.as_u16(), retry_after.as_deref(), &text);
        let mut res = (status, Json(json!({ "error": msg }))).into_response();
        if let Some(ra) = retry_after.and_then(|v| HeaderValue::from_str(&v).ok()) {
            res.headers_mut().insert(header::RETRY_AFTER, ra);
        }
        return res;
    }
    if let Ok(v) = serde_json::from_slice::<Value>(bytes) {
        if v.is_object() {
            return (status, Json(v)).into_response();
        }
    }
    let text = String::from_utf8_lossy(bytes);
    let snippet: String = text.trim().chars().take(512).collect();
    let msg = if snippet.is_empty() {
        format!("upstream error ({})", status.as_u16())
    } else {
        format!("upstream error ({}): {snippet}", status.as_u16())
    };
    (status, Json(json!({"error": msg}))).into_response()
}

/// Reads an upstream body, enforcing `max` bytes via content-length and while
/// streaming.
async fn read_limited(mut resp: reqwest::Response, max: usize) -> Result<Vec<u8>, Response> {
    if let Some(len) = resp.content_length() {
        if len as usize > max {
            return Err(upstream_too_large());
        }
    }
    let mut buf = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if buf.len() + chunk.len() > max {
                    return Err(upstream_too_large());
                }
                buf.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(e) => return Err(upstream_failed(e)),
        }
    }
    Ok(buf)
}

/// Request an upstream JSON document with method/optional JSON body; upstream
/// errors are returned as JSON with their status, invalid JSON becomes 502.
async fn upstream_json_with(
    st: &AppState,
    method: reqwest::Method,
    path: &str,
    key: &str,
    body: Option<&Value>,
) -> Result<Value, Response> {
    upstream_json_with_client(&st.client, st, method, path, key, body).await
}

/// Same as upstream_json_with but on a specific client (e.g. the no-redirect
/// poll client for video status).
async fn upstream_json_with_client(
    client: &reqwest::Client,
    st: &AppState,
    method: reqwest::Method,
    path: &str,
    key: &str,
    body: Option<&Value>,
) -> Result<Value, Response> {
    let mut req = client
        .request(method, format!("{}{}", st.base_url, path))
        .bearer_auth(key);
    if let Some(b) = body {
        req = req.json(b);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => return Err(upstream_failed(e)),
    };
    let status = passthrough_status(resp.status().as_u16());
    let retry_after = resp
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = read_limited(resp, MAX_JSON_GET_BYTES).await?;
    if !status.is_success() {
        return Err(upstream_error(status, retry_after, &bytes));
    }
    serde_json::from_slice::<Value>(&bytes).map_err(|_| {
        (StatusCode::BAD_GATEWAY, Json(json!({"error": "invalid upstream response"}))).into_response()
    })
}

/// GET an upstream JSON document with the given bearer key.
async fn upstream_json(st: &AppState, path: &str, key: &str) -> Result<Value, Response> {
    upstream_json_with(st, reqwest::Method::GET, path, key, None).await
}

/// POST an upstream JSON document with the given bearer key.
async fn upstream_json_post(
    st: &AppState,
    path: &str,
    key: &str,
    body: &Value,
) -> Result<Value, Response> {
    upstream_json_with(st, reqwest::Method::POST, path, key, Some(body)).await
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

/// GET /api/credits — prefer the management key when configured; a plain
/// inference key that gets 403 is told clearly that credits need an admin key.
async fn credits(State(st): State<AppState>) -> Response {
    let using_mgmt = st.management_key.is_some();
    let key = st.management_key.as_deref().unwrap_or(&st.api_key);
    match upstream_json(&st, "/credits", key).await {
        Ok(v) => Json(trim_credits(&v)).into_response(),
        Err(r) if !using_mgmt && r.status() == StatusCode::FORBIDDEN => (
            StatusCode::FORBIDDEN,
            Json(json!({"error": "credits require admin/management key"})),
        )
            .into_response(),
        Err(r) => r,
    }
}

/// GET /api/activity — needs the separate management key; 400 without it.
async fn activity(State(st): State<AppState>) -> Response {
    let Some(mgmt) = st.management_key.as_deref() else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "no management key"})))
            .into_response();
    };
    match upstream_json(&st, "/activity", mgmt).await {
        Ok(v) => Json(Value::Array(trim_activity(&v))).into_response(),
        Err(r) => r,
    }
}

#[derive(Deserialize)]
struct GenerationQuery {
    id: String,
}

/// GET /api/generation?id=gen-… — server metadata for one generation.
async fn generation(State(st): State<AppState>, Query(q): Query<GenerationQuery>) -> Response {
    let path = format!("/generation?id={}", encode_query(&q.id));
    match upstream_json(&st, &path, &st.api_key).await {
        Ok(v) => Json(trim_generation(&v)).into_response(),
        Err(r) => r,
    }
}

#[derive(Deserialize)]
struct FeedbackRequest {
    rating: String,
}

/// POST /api/generation/{id}/feedback — thumbs up/down on a generation. Needs
/// the management key; rating must be `up` or `down`.
async fn generation_feedback(
    State(st): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    payload: Result<Json<FeedbackRequest>, JsonRejection>,
) -> Response {
    let Some(mgmt) = st.management_key.as_deref() else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "no management key"})))
            .into_response();
    };
    let req = match payload {
        Ok(Json(req)) => req,
        Err(rejection) => {
            let status = rejection.status();
            return (status, Json(json!({"error": rejection.body_text()}))).into_response();
        }
    };
    if req.rating != "up" && req.rating != "down" {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "invalid rating"})))
            .into_response();
    }
    if id.trim().is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "invalid generation id"})))
            .into_response();
    }
    let path = format!("/generation/{}/feedback", encode_query(&id));
    match upstream_json_post(&st, &path, mgmt, &json!({"rating": req.rating})).await {
        Ok(v) => Json(v).into_response(),
        Err(r) => r,
    }
}

/// GET /api/presets — list OpenRouter presets (management key).
async fn presets(State(st): State<AppState>) -> Response {
    let Some(mgmt) = st.management_key.as_deref() else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "no management key"})))
            .into_response();
    };
    match upstream_json(&st, "/presets", mgmt).await {
        Ok(v) => Json(Value::Array(trim_presets(&v))).into_response(),
        Err(r) => r,
    }
}

/// POST /api/presets — create a preset from the current chat params (name,
/// model and supported sampling parameters only).
async fn create_preset(
    State(st): State<AppState>,
    payload: Result<Json<Value>, JsonRejection>,
) -> Response {
    let Some(mgmt) = st.management_key.as_deref() else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "no management key"})))
            .into_response();
    };
    let Json(v) = match payload {
        Ok(p) => p,
        Err(rejection) => {
            let status = rejection.status();
            return (status, Json(json!({"error": rejection.body_text()}))).into_response();
        }
    };
    let name = v["name"].as_str().map(str::trim).unwrap_or("");
    let model = v["model"].as_str().map(str::trim).unwrap_or("");
    if name.is_empty() || model.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "preset name and model are required"})),
        )
            .into_response();
    }
    let mut body = serde_json::Map::new();
    body.insert("name".into(), json!(name));
    body.insert("model".into(), json!(model));
    for field in ["temperature", "top_p", "max_completion_tokens", "seed"] {
        if let Some(x) = v.get(field).and_then(Value::as_f64) {
            body.insert(field.into(), json!(x));
        }
    }
    if let Some(re) = v.get("reasoning_effort").and_then(Value::as_str) {
        let re = re.trim().to_lowercase();
        if ["low", "medium", "high"].contains(&re.as_str()) {
            body.insert("reasoning_effort".into(), json!(re));
        }
    }
    match upstream_json_post(&st, "/presets", mgmt, &Value::Object(body)).await {
        Ok(v) => Json(v).into_response(),
        Err(r) => r,
    }
}

/// GET /api/keys — read-only list of API keys (management key).
async fn keys(State(st): State<AppState>) -> Response {
    let Some(mgmt) = st.management_key.as_deref() else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "no management key"})))
            .into_response();
    };
    match upstream_json(&st, "/keys", mgmt).await {
        Ok(v) => Json(Value::Array(trim_keys(&v))).into_response(),
        Err(r) => r,
    }
}

/// GET /api/models — fetches the upstream list and trims it; upstream errors are
/// JSON-wrapped.
async fn models(State(st): State<AppState>) -> Response {
    match upstream_json(&st, "/models", &st.api_key).await {
        Ok(v) => Json(Value::Array(trim_models(&v))).into_response(),
        Err(r) => r,
    }
}

#[derive(Deserialize)]
struct EndpointsQuery {
    model: String,
}

/// GET /api/endpoints?model=author/slug — provider endpoints for one model.
async fn endpoints(State(st): State<AppState>, Query(q): Query<EndpointsQuery>) -> Response {
    let Some(path) = endpoint_path(&q.model) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid model id"})),
        )
            .into_response();
    };
    match upstream_json(&st, &path, &st.api_key).await {
        Ok(v) => Json(trim_endpoints(&v)).into_response(),
        Err(r) => r,
    }
}

/// GET /api/key — trimmed credit info.
async fn key(State(st): State<AppState>) -> Response {
    match upstream_json(&st, "/key", &st.api_key).await {
        Ok(v) => Json(trim_key(&v)).into_response(),
        Err(r) => r,
    }
}

#[derive(Deserialize)]
struct ChatRequest {
    model: String,
    messages: Vec<Value>,
    temperature: Option<f64>,
    #[serde(alias = "max_tokens")]
    max_completion_tokens: Option<u32>,
    session_id: Option<String>,
    top_p: Option<f64>,
    seed: Option<i64>,
    reasoning_effort: Option<String>,
    tools: Option<Value>,
    provider: Option<Value>,
    web_search: Option<bool>,
}

/// POST /api/chat — streams the upstream SSE body through untouched.
async fn chat(
    State(st): State<AppState>,
    payload: Result<Json<ChatRequest>, JsonRejection>,
) -> Response {
    let req = match payload {
        Ok(Json(req)) => req,
        Err(rejection) => {
            let status = rejection.status();
            return (status, Json(json!({"error": rejection.body_text()}))).into_response();
        }
    };
    let tools = req
        .tools
        .filter(|t| !t.is_null())
        .or_else(|| (req.web_search == Some(true)).then(web_search_tools));
    let opts = ChatOptions {
        temperature: req.temperature,
        max_completion_tokens: req.max_completion_tokens,
        top_p: req.top_p,
        seed: req.seed,
        reasoning_effort: req.reasoning_effort,
        session_id: req.session_id,
        tools,
        provider: req.provider,
    };
    let body = chat_request_body(&req.model, &req.messages, &opts);
    let resp = match tokio::time::timeout(
        crate::STREAM_HANDSHAKE_TIMEOUT,
        st.stream_client
            .post(format!("{}/chat/completions", st.base_url))
            .bearer_auth(&st.api_key)
            .json(&body)
            .send(),
    )
    .await
    {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => return upstream_failed(e),
        Err(_) => {
            return (
                StatusCode::GATEWAY_TIMEOUT,
                Json(json!({"error": "upstream request timed out"})),
            )
                .into_response()
        }
    };
    let status = passthrough_status(resp.status().as_u16());
    if !status.is_success() {
        let retry_after = resp
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let bytes = match read_limited(resp, MAX_JSON_GET_BYTES).await {
            Ok(b) => b,
            Err(r) => return r,
        };
        return upstream_error(status, retry_after, &bytes);
    }
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/event-stream")
        .to_string();
    let retry_after = resp
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| HeaderValue::from_str(v).ok());
    let gen_id = resp.headers().get("x-generation-id").cloned();
    let mut out = Response::new(Body::from_stream(resp.bytes_stream()));
    *out.status_mut() = status;
    out.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&content_type)
            .unwrap_or(HeaderValue::from_static("text/event-stream")),
    );
    if let Some(ra) = retry_after {
        out.headers_mut().insert(header::RETRY_AFTER, ra);
    }
    if let Some(gen_id) = gen_id {
        out.headers_mut().insert("x-generation-id", gen_id);
    }
    out
}


#[derive(Deserialize)]
struct TranscribeRequest {
    audio: String,
    model: Option<String>,
}

/// POST /api/transcribe — audio data URL -> OpenRouter STT -> { text }.
async fn transcribe(
    State(st): State<AppState>,
    payload: Result<Json<TranscribeRequest>, JsonRejection>,
) -> Response {
    let req = match payload {
        Ok(Json(req)) => req,
        Err(rejection) => {
            let status = rejection.status();
            return (status, Json(json!({"error": rejection.body_text()}))).into_response();
        }
    };
    let Some(body) = transcription_request_body(&req.audio, req.model.as_deref()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid audio data"})),
        )
            .into_response();
    };
    let resp = match st
        .client
        .post(format!("{}/audio/transcriptions", st.base_url))
        .bearer_auth(&st.api_key)
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return upstream_failed(e),
    };
    let status = passthrough_status(resp.status().as_u16());
    let retry_after = resp
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = match read_limited(resp, MAX_JSON_GET_BYTES).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    if !status.is_success() {
        return upstream_error(status, retry_after, &bytes);
    }
    let v: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({"error": "invalid upstream response"})),
            )
                .into_response()
        }
    };
    let mut out = json!({"text": v["text"].as_str().unwrap_or("")});
    if !v["usage"].is_null() {
        out["usage"] = v["usage"].clone();
    }
    Json(out).into_response()
}

#[derive(Deserialize)]
struct SpeechRequest {
    input: String,
    model: Option<String>,
    voice: Option<String>,
}

/// POST /api/speech — text -> OpenRouter TTS raw audio -> base64 JSON.
async fn speech(
    State(st): State<AppState>,
    payload: Result<Json<SpeechRequest>, JsonRejection>,
) -> Response {
    let req = match payload {
        Ok(Json(req)) => req,
        Err(rejection) => {
            let status = rejection.status();
            return (status, Json(json!({"error": rejection.body_text()}))).into_response();
        }
    };
    let Some(body) = speech_request_body(&req.input, req.model.as_deref(), req.voice.as_deref()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "empty input"})),
        )
            .into_response();
    };
    let resp = match st
        .client
        .post(format!("{}/audio/speech", st.base_url))
        .bearer_auth(&st.api_key)
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return upstream_failed(e),
    };
    let status = passthrough_status(resp.status().as_u16());
    let retry_after = resp
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mpeg")
        .to_string();
    let bytes = match read_limited(resp, MAX_JSON_GET_BYTES).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    if !status.is_success() {
        return upstream_error(status, retry_after, &bytes);
    }
    Json(json!({
        "audio_base64": base64_encode(&bytes),
        "content_type": content_type,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct MediaRequest {
    model: String,
    prompt: String,
    /// Source image URLs/data URLs for image editing (ignored by other media).
    #[serde(default)]
    references: Option<Vec<String>>,
}

fn parse_media_request(payload: Result<Json<MediaRequest>, JsonRejection>) -> Result<MediaRequest, Response> {
    match payload {
        Ok(Json(req)) => Ok(req),
        Err(rejection) => {
            let status = rejection.status();
            Err((status, Json(json!({"error": rejection.body_text()}))).into_response())
        }
    }
}

/// GET /api/images/models — image models trimmed to id/name/description.
async fn image_models(State(st): State<AppState>) -> Response {
    match upstream_json(&st, "/images/models", &st.api_key).await {
        Ok(v) => Json(Value::Array(trim_image_models(&v))).into_response(),
        Err(r) => r,
    }
}

/// POST /api/images — {model, prompt} -> {images: [url…]}.
async fn generate_image(
    State(st): State<AppState>,
    payload: Result<Json<MediaRequest>, JsonRejection>,
) -> Response {
    let req = match parse_media_request(payload) {
        Ok(r) => r,
        Err(r) => return r,
    };
    let references = req.references.unwrap_or_default();
    let Some(body) = image_request_body(&req.model, &req.prompt, &references) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "model and prompt are required"})),
        )
            .into_response();
    };
    match upstream_json_post(&st, "/images", &st.api_key, &body).await {
        Ok(v) => Json(json!({"images": trim_images(&v)})).into_response(),
        Err(r) => r,
    }
}

/// GET /api/videos/models — video models trimmed to id/name/description.
async fn video_models(State(st): State<AppState>) -> Response {
    match upstream_json(&st, "/videos/models", &st.api_key).await {
        Ok(v) => Json(Value::Array(trim_video_models(&v))).into_response(),
        Err(r) => r,
    }
}

/// POST /api/videos — {model, prompt} -> {id, status}.
async fn generate_video(
    State(st): State<AppState>,
    payload: Result<Json<MediaRequest>, JsonRejection>,
) -> Response {
    let req = match parse_media_request(payload) {
        Ok(r) => r,
        Err(r) => return r,
    };
    let Some(body) = video_request_body(&req.model, &req.prompt) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "model and prompt are required"})),
        )
            .into_response();
    };
    match upstream_json_post(&st, "/videos", &st.api_key, &body).await {
        Ok(v) => Json(trim_video_submit(&v)).into_response(),
        Err(r) => r,
    }
}

/// GET /api/videos/{id} — poll video generation status (no redirects).
async fn video_status(
    State(st): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    let Some(path) = video_status_path(&id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid video id"})),
        )
            .into_response();
    };
    match upstream_json_with_client(
        &st.poll_client,
        &st,
        reqwest::Method::GET,
        &path,
        &st.api_key,
        None,
    )
    .await
    {
        Ok(v) => Json(trim_video_status(&v)).into_response(),
        Err(r) => r,
    }
}

#[cfg(test)]
mod tests {
    use super::tokens_equal;

    #[test]
    fn tokens_equal_checks_full_value() {
        assert!(tokens_equal("abcdef0123456789", "abcdef0123456789"));
        assert!(!tokens_equal("abcdef0123456789", "abcdef0123456788"));
        assert!(!tokens_equal("abcdef0123456789", "abcdef01234567890"));
        assert!(!tokens_equal("", "a"));
        assert!(tokens_equal("", ""));
    }
}
