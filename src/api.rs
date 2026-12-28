use crate::openrouter::{trim_key, trim_models};
use crate::AppState;
use axum::body::Body;
use axum::extract::{Request, State};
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

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/models", get(models))
        .route("/key", get(key))
        .route("/chat", post(chat))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_token));
    Router::new()
        .route("/", get(index))
        .route("/style.css", get(css))
        .route("/app.js", get(js))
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

fn passthrough_status(code: u16) -> StatusCode {
    StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY)
}

fn upstream_failed(e: reqwest::Error) -> Response {
    (StatusCode::BAD_GATEWAY, Json(json!({"error": format!("upstream request failed: {e}")})))
        .into_response()
}

/// GET /api/models — fetches the upstream list and trims it; upstream errors pass through.
async fn models(State(st): State<AppState>) -> Response {
    let resp = match st
        .client
        .get(format!("{}/models", st.base_url))
        .bearer_auth(&st.api_key)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return upstream_failed(e),
    };
    let status = passthrough_status(resp.status().as_u16());
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => return upstream_failed(e),
    };
    if !status.is_success() {
        return (status, [(header::CONTENT_TYPE, "application/json")], bytes).into_response();
    }
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(v) => Json(Value::Array(trim_models(&v))).into_response(),
        Err(_) => (StatusCode::BAD_GATEWAY, Json(json!({"error": "invalid upstream response"})))
            .into_response(),
    }
}

/// GET /api/key — trimmed credit info.
async fn key(State(st): State<AppState>) -> Response {
    let resp = match st
        .client
        .get(format!("{}/key", st.base_url))
        .bearer_auth(&st.api_key)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return upstream_failed(e),
    };
    let status = passthrough_status(resp.status().as_u16());
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => return upstream_failed(e),
    };
    if !status.is_success() {
        return (status, [(header::CONTENT_TYPE, "application/json")], bytes).into_response();
    }
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(v) => Json(trim_key(&v)).into_response(),
        Err(_) => (StatusCode::BAD_GATEWAY, Json(json!({"error": "invalid upstream response"})))
            .into_response(),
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
    let resp = match st
        .client
        .post(format!("{}/chat/completions", st.base_url))
        .bearer_auth(&st.api_key)
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return upstream_failed(e),
    };
    let status = passthrough_status(resp.status().as_u16());
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/event-stream")
        .to_string();
    let mut out = Response::new(Body::from_stream(resp.bytes_stream()));
    *out.status_mut() = status;
    out.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&content_type)
            .unwrap_or(HeaderValue::from_static("text/event-stream")),
    );
    out
}
