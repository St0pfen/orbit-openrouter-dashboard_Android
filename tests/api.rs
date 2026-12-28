use axum::body::{to_bytes, Body};
use axum::extract::State;
use axum::http::{header, HeaderMap, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

use openrouter_mobile::{app, AppState};

const TOKEN: &str = "test-token";
const KEY: &str = "test-key";

const SSE: &str = concat!(
    "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n",
    "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n",
    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":2,\"total_tokens\":7,\"cost\":0.0001}}\n\n",
    "data: [DONE]\n\n"
);

fn authorized(h: &HeaderMap) -> bool {
    h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) == Some("Bearer test-key")
}

async fn mock_models(State(()): State<()>, h: HeaderMap) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    Json(json!({"data": [
        {
            "id": "m/one", "name": "Model One", "description": "desc",
            "context_length": 128000,
            "pricing": {"prompt": "0.000001", "completion": "0.000002", "image": "0"},
            "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
            "top_provider": {"context_length": 128000}
        },
        {
            "id": "m/two", "name": "Model Two", "description": "desc2",
            "context_length": 32000,
            "pricing": {"prompt": "0", "completion": "0"},
            "architecture": {"input_modalities": ["text"]}
        }
    ]}))
    .into_response()
}

async fn mock_key(State(()): State<()>, h: HeaderMap) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    Json(json!({"data": {
        "label": "secret-label", "usage": 1.5, "usage_daily": 0.25, "usage_monthly": 1.5,
        "limit": 10.0, "limit_remaining": 8.5, "is_free_tier": false, "rate_limit": {}
    }}))
    .into_response()
}

async fn mock_chat(State(()): State<()>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if body["stream"] != json!(true) || body["messages"].as_array().map_or(true, |m| m.is_empty()) {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": {"message": "bad request"}})))
            .into_response();
    }
    if body["model"] == "bad" {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": {"message": "bad is not a valid model ID", "code": 400}})),
        )
            .into_response();
    }
    ([(header::CONTENT_TYPE, "text/event-stream")], SSE).into_response()
}

async fn spawn_mock() -> String {
    let router = Router::new()
        .route("/models", get(mock_models))
        .route("/key", get(mock_key))
        .route("/chat/completions", post(mock_chat))
        .with_state(());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{addr}")
}

async fn test_app() -> Router {
    let base = spawn_mock().await;
    app(AppState::new(KEY, base, TOKEN))
}

async fn body_json(resp: Response) -> Value {
    let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn api_requires_token() {
    let app = test_app().await;
    for (method, uri, body) in [
        ("GET", "/api/models", None),
        ("GET", "/api/key", None),
        (
            "POST",
            "/api/chat",
            Some(json!({"model": "m/one", "messages": [{"role": "user", "content": "hi"}]})),
        ),
    ] {
        let mut req = Request::builder().method(method).uri(uri);
        if body.is_some() {
            req = req.header(header::CONTENT_TYPE, "application/json");
        }
        let req = req.body(Body::from(body.unwrap_or(Value::Null).to_string())).unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{method} {uri}");
        assert_eq!(body_json(resp).await, json!({"error": "unauthorized"}));
    }
}

#[tokio::test]
async fn models_returns_trimmed_list() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/models")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let v = body_json(resp).await;
    let models = v.as_array().expect("array of models");
    assert_eq!(models.len(), 2);
    let mut keys: Vec<_> = models[0].as_object().unwrap().keys().cloned().collect();
    keys.sort();
    assert_eq!(
        keys,
        vec!["completion", "context_length", "id", "input_modalities", "name", "prompt"]
    );
    assert_eq!(
        models[0],
        json!({
            "id": "m/one", "name": "Model One", "context_length": 128000,
            "prompt": 0.000001, "completion": 0.000002, "input_modalities": ["text", "image"]
        })
    );
    assert_eq!(models[1]["prompt"], json!(0.0));
}

#[tokio::test]
async fn key_returns_trimmed_credit_info() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/key")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!({"usage": 1.5, "usage_daily": 0.25, "usage_monthly": 1.5, "limit": 10.0, "limit_remaining": 8.5})
    );
}

#[tokio::test]
async fn chat_streams_upstream_bytes_unchanged() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"model": "m/one", "messages": [{"role": "user", "content": "hi"}], "temperature": 0.5})
                .to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers()[header::CONTENT_TYPE], "text/event-stream");
    let mut body = resp.into_body();
    let mut out = Vec::new();
    while let Some(frame) = body.frame().await {
        out.extend_from_slice(&frame.unwrap().into_data().unwrap());
    }
    assert_eq!(String::from_utf8(out).unwrap(), SSE);
}

#[tokio::test]
async fn chat_passes_upstream_error_through() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"model": "bad", "messages": [{"role": "user", "content": "hi"}]}).to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        body_json(resp).await,
        json!({"error": {"message": "bad is not a valid model ID", "code": 400}})
    );
}

#[tokio::test]
async fn static_routes_need_no_token() {
    let app = test_app().await;
    for (uri, needle) in [
        ("/", "<html"),
        ("/style.css", "prefers-color-scheme"),
        ("/app.js", "localStorage"),
    ] {
        let req = Request::builder().uri(uri).body(Body::empty()).unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{uri}");
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains(needle), "{uri} missing {needle}");
    }
}
