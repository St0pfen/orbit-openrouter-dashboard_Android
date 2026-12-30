use crate::http_error::format_http_error;
use crate::openrouter::{trim_activity, trim_credits, trim_generation, trim_key, trim_models};
use crate::AppState;
use axum::body::Body;
use axum::extract::{Query, Request, State};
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
const UITEST: &str = include_str!("../web/uitest.html");

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/models", get(models))
        .route("/key", get(key))
        .route("/credits", get(credits))
        .route("/activity", get(activity))
        .route("/generation", get(generation))
        .route("/chat", post(chat))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_token));
    Router::new()
        .route("/", get(index))
        .route("/style.css", get(css))
        .route("/app.js", get(js))
        .route("/lib.js", get(lib))
        .route("/uitest.html", get(uitest))
        .nest("/api", api)
        .with_state(state)
}

async fn require_token(State(st): State<AppState>, req: Request, next: Next) -> Response {
    if req.headers().get("x-access-token").and_then(|v| v.to_str().ok())
        != Some(st.token.as_str())
    {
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

/// Convert a non-success upstream response into a client error. Ordinary errors
/// pass the upstream status + body through unchanged; 429 responses get a clear
/// message that includes the Retry-After seconds and keep the header.
fn upstream_error_response(
    status: StatusCode,
    retry_after: Option<String>,
    bytes: bytes::Bytes,
) -> Response {
    if status == StatusCode::TOO_MANY_REQUESTS {
        let body = String::from_utf8_lossy(&bytes);
        let msg = format_http_error(status.as_u16(), retry_after.as_deref(), &body);
        let mut res = (status, Json(json!({ "error": msg }))).into_response();
        if let Some(ra) = retry_after.and_then(|v| HeaderValue::from_str(&v).ok()) {
            res.headers_mut().insert(header::RETRY_AFTER, ra);
        }
        return res;
    }
    (status, [(header::CONTENT_TYPE, "application/json")], bytes).into_response()
}

/// GET an upstream JSON document with the given bearer key; upstream errors pass
/// through unchanged (status + body, 429 clarified), invalid JSON becomes 502.
async fn upstream_json(st: &AppState, path: &str, key: &str) -> Result<Value, Response> {
    let resp = match st
        .client
        .get(format!("{}{}", st.base_url, path))
        .bearer_auth(key)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return Err(upstream_failed(e)),
    };
    let status = passthrough_status(resp.status().as_u16());
    let retry_after = resp
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => return Err(upstream_failed(e)),
    };
    if !status.is_success() {
        return Err(upstream_error_response(status, retry_after, bytes));
    }
    serde_json::from_slice::<Value>(&bytes).map_err(|_| {
        (StatusCode::BAD_GATEWAY, Json(json!({"error": "invalid upstream response"}))).into_response()
    })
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

/// GET /api/models — fetches the upstream list and trims it; upstream errors pass through.
async fn models(State(st): State<AppState>) -> Response {
    match upstream_json(&st, "/models", &st.api_key).await {
        Ok(v) => Json(Value::Array(trim_models(&v))).into_response(),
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
    max_tokens: Option<u32>,
}

/// POST /api/chat — streams the upstream SSE body through untouched.
async fn chat(State(st): State<AppState>, Json(req): Json<ChatRequest>) -> Response {
    let mut body = json!({"model": req.model, "messages": req.messages, "stream": true});
    if let Some(t) = req.temperature {
        body["temperature"] = json!(t);
    }
    if let Some(m) = req.max_tokens {
        body["max_tokens"] = json!(m);
    }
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
    out
}
