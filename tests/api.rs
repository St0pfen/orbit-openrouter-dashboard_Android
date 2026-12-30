use axum::body::{to_bytes, Body};
use axum::extract::{DefaultBodyLimit, State};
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
const MGMT_KEY: &str = "mgmt-test-key";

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
            "pricing": {"prompt": "0.000001", "completion": "0.000002", "request": "0", "image": "0"},
            "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
            "top_provider": {"context_length": 128000}
        },
        {
            "id": "m/two", "name": "Model Two", "description": "desc2",
            "context_length": 32000,
            "pricing": {"prompt": "0", "completion": "0", "request": "0"},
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
        "label": "secret-label", "usage": 1.5, "usage_daily": 0.25, "usage_weekly": 0.75, "usage_monthly": 1.5,
        "limit": 10.0, "limit_remaining": 8.5, "is_management_key": false, "is_provisioning_key": false,
        "limit_reset": "monthly", "expires_at": "2027-01-01T00:00:00Z", "is_free_tier": false,
        "include_byok_in_limit": true, "byok_usage": 0.42,
        "byok_usage_daily": 0.02, "byok_usage_weekly": 0.1, "byok_usage_monthly": 0.3,
        "rate_limit": {}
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
    if body["stream_options"]["include_usage"] != json!(true) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": {"message": "missing stream_options.include_usage"}})),
        )
            .into_response();
    }
    if body["model"] == "check-session" {
        return Json(json!({ "session_id": body["session_id"] })).into_response();
    }
    if body["model"] == "check-max" {
        return Json(json!({
            "max_completion_tokens": body["max_completion_tokens"],
            "max_tokens": body["max_tokens"]
        }))
        .into_response();
    }
    if body["model"] == "check-provider" {
        return Json(json!({ "provider": body["provider"] })).into_response();
    }
    if body["model"] == "check-opts" {
        return Json(json!({
            "temperature": body["temperature"],
            "top_p": body["top_p"],
            "max_completion_tokens": body["max_completion_tokens"],
            "seed": body["seed"],
            "reasoning": body["reasoning"]
        }))
        .into_response();
    }
    if body["model"] == "bad" {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": {"message": "bad is not a valid model ID", "code": 400}})),
        )
            .into_response();
    }
    if body["model"] == "text-error" {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            [(header::CONTENT_TYPE, "text/plain")],
            "upstream boom",
        )
            .into_response();
    }
    ([(header::CONTENT_TYPE, "text/event-stream")], SSE).into_response()
}

async fn mock_credits(State(()): State<()>, h: HeaderMap) -> Response {
    let auth = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok());
    if auth == Some("Bearer text-key") {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            [(header::CONTENT_TYPE, "text/plain")],
            "upstream exploded",
        )
            .into_response();
    }
    if auth == Some("Bearer huge-key") {
        return (
            [(header::CONTENT_TYPE, "application/json")],
            vec![b'x'; 10 * 1024 * 1024 + 1],
        )
            .into_response();
    }
    match auth {
        Some("Bearer rl-key") => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                [
                    (header::CONTENT_TYPE, "application/json"),
                    (header::RETRY_AFTER, "3"),
                ],
                r#"{"error":{"message":"Rate limit exceeded"}}"#,
            )
                .into_response();
        }
        Some("Bearer forbidden-key") => {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({"error": {"message": "Only management keys can access credits"}})),
            )
                .into_response();
        }
        Some("Bearer mgmt-test-key") => {
            return Json(json!({"data": {"total_credits": 100.0, "total_usage": 25.0}}))
                .into_response();
        }
        _ => {}
    }
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    Json(json!({"data": {"total_credits": 70.0, "total_usage": 48.42, "extra": "ignored"}}))
        .into_response()
}

async fn mock_activity(State(()): State<()>, h: HeaderMap) -> Response {
    let is_mgmt = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
        == Some("Bearer mgmt-test-key");
    if !is_mgmt {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": {
                "message": "Only management keys can fetch activity for an account",
                "code": 403
            }})),
        )
            .into_response();
    }
    Json(json!({"data": [
        {
            "date": "2026-12-28 00:00:00", "model_permaslug": "deepseek/deepseek-v4.1-flash-20261214",
            "endpoint_id": "22a1dad1", "usage": 0.009724, "byok_usage_inference": 0,
            "requests": 30, "prompt_tokens": 2089905, "completion_tokens": 7115,
            "reasoning_tokens": 2765, "cached_tokens": 2023360, "byok_requests": 0,
            "model": "deepseek/deepseek-v4.1-flash-1214", "provider_name": "deepseek"
        },
        {
            "date": "2026-12-27", "model": "m/two", "provider_name": "Provider Two",
            "requests": 1, "prompt_tokens": 7, "completion_tokens": 2,
            "reasoning_tokens": 0, "cached_tokens": 0, "usage": 0.002
        }
    ]}))
    .into_response()
}

async fn mock_generation(
    State(()): State<()>,
    h: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if q.get("id").map(String::as_str) != Some("gen-abc") {
        return (StatusCode::NOT_FOUND, Json(json!({"error": {"message": "not found"}})))
            .into_response();
    }
    Json(json!({"data": {
        "id": "gen-abc", "model": "m/one", "provider_name": "Provider One",
        "created_at": "2026-12-29T10:00:00Z", "latency": 1.2, "generation_time": 0.8,
        "finish_reason": "stop", "tokens_prompt": 10, "tokens_completion": 5,
        "tokens_reasoning": 2, "usage": 0.01, "streamed": true, "cancelled": false,
        "is_byok": false, "request_id": "req-1", "extra": "ignored"
    }}))
    .into_response()
}

async fn mock_endpoints(
    State(()): State<()>,
    h: HeaderMap,
    axum::extract::Path((author, slug)): axum::extract::Path<(String, String)>,
) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if author != "m" || slug != "one" {
        return (StatusCode::NOT_FOUND, Json(json!({"error": {"message": "not found"}})))
            .into_response();
    }
    Json(json!({"data": {
        "id": "m/one",
        "name": "Model One",
        "endpoints": [{
            "name": "Provider One",
            "provider_name": "provider_one",
            "context_length": 128000,
            "quantization": "fp8",
            "max_completion_tokens": 8192,
            "uptime_last_5m": 99.1,
            "uptime_last_30m": 98.7,
            "uptime_last_1d": 99.9,
            "latency_last_30m": {"p50": 1.2, "p95": 4.0},
            "throughput_last_30m": {"p50": 45.0, "p95": 80.0},
            "supported_parameters": ["temperature", "tools"],
            "pricing": {"prompt": "0.000001", "completion": "0.000002", "request": "0", "image": "0"},
            "stats": {"ignored": true}
        }]
    }}))
    .into_response()
}

async fn mock_transcriptions(State(()): State<()>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if body["model"] != json!("openai/whisper-1")
        || body["input_audio"]["data"] != json!("QUJD")
        || body["input_audio"]["format"] != json!("webm")
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": {"message": "bad transcription request"}})),
        )
            .into_response();
    }
    Json(json!({
        "text": "hello world",
        "usage": {"seconds": 1.2, "total_tokens": 5, "cost": 0.0001}
    }))
    .into_response()
}

async fn mock_speech(State(()): State<()>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if body["model"] != json!("openai/gpt-4o-mini-tts")
        || body["voice"] != json!("alloy")
        || body["response_format"] != json!("mp3")
        || body["input"] != json!("say hi")
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": {"message": "bad speech request"}})),
        )
            .into_response();
    }
    ([(header::CONTENT_TYPE, "audio/mpeg")], b"ID3".to_vec()).into_response()
}

async fn mock_image_models(State(()): State<()>, h: HeaderMap) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    Json(json!({"data": [
        {"id": "img/one", "name": "Img One", "description": "image model", "extra": "ignored"}
    ]}))
    .into_response()
}

async fn mock_generate_image(State(()): State<()>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let model = &body["model"];
    let ok = if model == &json!("img/one") {
        body["prompt"] == json!("a cat") && body.get("input_references").is_none()
    } else if model == &json!("img/ref") {
        body["prompt"] == json!("a cat")
            && body.get("input_references")
                == Some(&json!([
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}},
                    {"type": "image_url", "image_url": {"url": "https://cdn.example/src.png"}}
                ]))
    } else {
        false
    };
    if !ok {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": {"message": "bad image request"}})),
        )
            .into_response();
    }
    Json(json!({"data": [
        {"url": "https://cdn.example/a.png"},
        {"b64_json": "QUJD"},
        {"url": ""},
        {"extra": "ignored"}
    ]}))
    .into_response()
}

async fn mock_video_models(State(()): State<()>, h: HeaderMap) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    Json(json!({"data": [
        {"id": "vid/one", "name": "Vid One", "description": "video model", "extra": "ignored"}
    ]}))
    .into_response()
}

async fn mock_generate_video(State(()): State<()>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if body["model"] != json!("vid/one") || body["prompt"] != json!("a clip") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": {"message": "bad video request"}})),
        )
            .into_response();
    }
    Json(json!({
        "id": "vid_123",
        "status": "queued",
        "polling_url": "supplied-by-mock",
        "extra": "ignored"
    }))
    .into_response()
}

async fn mock_video_status(
    State(()): State<()>,
    h: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match id.as_str() {
        "vid_123" => Json(json!({"id": "vid_123", "status": "in_progress", "extra": "ignored"})).into_response(),
        "vid_done" => Json(json!({
            "id": "vid_done",
            "status": "completed",
            "unsigned_urls": ["https://cdn.example/v.mp4"],
            "extra": "ignored"
        }))
        .into_response(),
        "vid_fail" => Json(json!({
            "id": "vid_fail",
            "status": "failed",
            "error": {"message": "bad prompt"}
        }))
        .into_response(),
        _ => (StatusCode::NOT_FOUND, Json(json!({"error": {"message": "not found"}}))).into_response(),
    }
}

async fn mock_generation_feedback(
    State(()): State<()>,
    h: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(body): Json<Value>,
) -> Response {
    if h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
        != Some("Bearer mgmt-test-key")
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": {"message": "management key required"}})),
        )
            .into_response();
    }
    if id != "gen-abc" {
        return (StatusCode::NOT_FOUND, Json(json!({"error": {"message": "not found"}})))
            .into_response();
    }
    if body["rating"] != json!("up") && body["rating"] != json!("down") {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": {"message": "bad rating"}})))
            .into_response();
    }
    Json(json!({"data": {"success": true, "id": id, "rating": body["rating"]}})).into_response()
}

async fn mock_presets_list(State(()): State<()>, h: HeaderMap) -> Response {
    if h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
        != Some("Bearer mgmt-test-key")
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": {"message": "management key required"}})),
        )
            .into_response();
    }
    Json(json!({"data": [
        {
            "id": "p1", "name": "My Preset", "slug": "my-preset", "status": "active",
            "creator_user_id": "user-secret", "workspace_id": "ws",
            "designated_version": {"config": {"model": "m/one", "temperature": 0.5}},
            "created_at": "2026-04-20T10:00:00Z", "updated_at": "2026-04-21T10:00:00Z"
        }
    ]}))
    .into_response()
}

async fn mock_presets_create(
    State(()): State<()>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
        != Some("Bearer mgmt-test-key")
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": {"message": "management key required"}})),
        )
            .into_response();
    }
    Json(json!({"data": {
        "id": "p-new", "name": body["name"], "slug": "new-preset", "status": "active",
        "designated_version": {"config": {
            "model": body["model"], "temperature": body["temperature"]
        }}
    }}))
    .into_response()
}

async fn mock_keys(State(()): State<()>, h: HeaderMap) -> Response {
    if h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
        != Some("Bearer mgmt-test-key")
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": {"message": "management key required"}})),
        )
            .into_response();
    }
    Json(json!({"data": [
        {
            "hash": "abc", "label": "Prod", "name": "My Key", "usage": 25.5,
            "limit": 100, "limit_remaining": 74.5, "disabled": false,
            "expires_at": "2027-12-31T23:59:59Z", "workspace_id": "ws",
            "creator_user_id": "user-secret"
        }
    ]}))
    .into_response()
}

async fn spawn_mock() -> String {
    let router = Router::new()
        .route("/models", get(mock_models))
        .route("/models/{author}/{slug}/endpoints", get(mock_endpoints))
        .route("/key", get(mock_key))
        .route("/credits", get(mock_credits))
        .route("/activity", get(mock_activity))
        .route("/generation", get(mock_generation))
        .route("/generation/{id}/feedback", post(mock_generation_feedback))
        .route("/presets", get(mock_presets_list).post(mock_presets_create))
        .route("/keys", get(mock_keys))
        .route("/chat/completions", post(mock_chat))
        .route("/audio/transcriptions", post(mock_transcriptions))
        .route("/audio/speech", post(mock_speech))
        .route("/images/models", get(mock_image_models))
        .route("/images", post(mock_generate_image))
        .route("/videos/models", get(mock_video_models))
        .route("/videos", post(mock_generate_video))
        .route("/videos/{id}", get(mock_video_status))
        .layer(DefaultBodyLimit::max(20 * 1024 * 1024))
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

async fn test_app_with_mgmt() -> Router {
    let base = spawn_mock().await;
    app(AppState::new(KEY, base, TOKEN).with_management_key(MGMT_KEY))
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
        ("GET", "/api/endpoints?model=m%2Fone", None),
        ("GET", "/api/key", None),
        ("GET", "/api/images/models", None),
        ("GET", "/api/videos/models", None),
        ("GET", "/api/videos/vid_123", None),
        (
            "POST",
            "/api/images",
            Some(json!({"model": "img/one", "prompt": "a cat"})),
        ),
        (
            "POST",
            "/api/videos",
            Some(json!({"model": "vid/one", "prompt": "a clip"})),
        ),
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
        vec!["completion", "context_length", "id", "input_modalities", "name", "output_modalities", "prompt", "request"]
    );
    assert_eq!(
        models[0],
        json!({
            "id": "m/one", "name": "Model One", "context_length": 128000,
            "prompt": 0.000001, "completion": 0.000002, "request": 0.0,
            "input_modalities": ["text", "image"], "output_modalities": ["text"]
        })
    );
    assert_eq!(models[1]["prompt"], json!(0.0));
    assert_eq!(models[1]["request"], json!(0.0));
    assert_eq!(models[1]["output_modalities"], json!([]));
}

#[tokio::test]
async fn endpoints_returns_trimmed_provider_list_and_strips_variant() {
    let app = test_app().await;
    for model in ["m/one", "m/one:free"] {
        let uri = format!("/api/endpoints?model={}", model.replace('/', "%2F").replace(':', "%3A"));
        let req = Request::builder()
            .uri(uri)
            .header("x-access-token", TOKEN)
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{model}");
        assert_eq!(
            body_json(resp).await,
            json!({
                "id": "m/one",
                "name": "Model One",
                "endpoints": [{
                    "name": "Provider One",
                    "uptime_last_5m": 99.1,
                    "uptime_last_30m": 98.7,
                    "uptime_last_1d": 99.9,
                    "latency_last_30m_p50": 1.2,
                    "throughput_last_30m_p50": 45.0,
                    "quantization": "fp8",
                    "context_length": 128000,
                    "max_completion_tokens": 8192,
                    "supported_parameters": ["temperature", "tools"],
                    "pricing": {"prompt": 0.000001, "completion": 0.000002, "request": 0.0}
                }]
            }),
            "{model}"
        );
    }
}

#[tokio::test]
async fn endpoints_rejects_invalid_model_id() {
    let app = test_app().await;
    for model in ["", "m", "a%2Fb%2Fc", "bad%20id%2Fone"] {
        let req = Request::builder()
            .uri(format!("/api/endpoints?model={model}"))
            .header("x-access-token", TOKEN)
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{model}");
        assert_eq!(body_json(resp).await, json!({"error": "invalid model id"}));
    }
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
        json!({
            "usage": 1.5, "usage_daily": 0.25, "usage_weekly": 0.75, "usage_monthly": 1.5,
            "limit": 10.0, "limit_remaining": 8.5, "label": "secret-label",
            "is_management_key": false, "is_provisioning_key": false, "limit_reset": "monthly",
            "expires_at": "2027-01-01T00:00:00Z", "is_free_tier": false,
            "include_byok_in_limit": true, "byok_usage": 0.42,
            "byok_usage_daily": 0.02, "byok_usage_weekly": 0.1, "byok_usage_monthly": 0.3
        })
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
async fn chat_uses_max_completion_tokens_with_legacy_alias() {
    let app = test_app().await;
    for field in ["max_tokens", "max_completion_tokens"] {
        let req = Request::builder()
            .method("POST")
            .uri("/api/chat")
            .header("x-access-token", TOKEN)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "model": "check-max",
                    "messages": [{"role": "user", "content": "hi"}],
                    field: 42
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{field}");
        assert_eq!(
            body_json(resp).await,
            json!({"max_completion_tokens": 42, "max_tokens": null}),
            "{field}"
        );
    }
}

#[tokio::test]
async fn chat_forwards_session_id_and_omits_blank() {
    let app = test_app().await;
    for (input, expected) in [(json!("orbit-38b29a05"), json!("orbit-38b29a05")), (json!("   "), json!(null))] {
        let req = Request::builder()
            .method("POST")
            .uri("/api/chat")
            .header("x-access-token", TOKEN)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "model": "check-session",
                    "messages": [{"role": "user", "content": "hi"}],
                    "session_id": input
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body_json(resp).await, json!({ "session_id": expected }));
    }
}

#[tokio::test]
async fn chat_forwards_optional_params() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "model": "check-opts",
                "messages": [{"role": "user", "content": "hi"}],
                "temperature": 0.7,
                "top_p": 0.8,
                "max_completion_tokens": 99,
                "seed": 12345,
                "reasoning_effort": "medium"
            })
            .to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!({
            "temperature": 0.7,
            "top_p": 0.8,
            "max_completion_tokens": 99,
            "seed": 12345,
            "reasoning": {"effort": "medium"}
        })
    );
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
async fn credits_returns_trimmed_credits() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/credits")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(body_json(resp).await, json!({"total_credits": 70.0, "total_usage": 48.42}));
}

#[tokio::test]
async fn credits_prefers_management_key_when_stored() {
    let app = test_app_with_mgmt().await;
    let req = Request::builder()
        .uri("/api/credits")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(body_json(resp).await, json!({"total_credits": 100.0, "total_usage": 25.0}));
}

#[tokio::test]
async fn credits_inference_key_403_gets_clear_message() {
    let base = spawn_mock().await;
    let app = app(AppState::new("forbidden-key", base, TOKEN));
    let req = Request::builder()
        .uri("/api/credits")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        body_json(resp).await,
        json!({"error": "credits require admin/management key"})
    );
}

#[tokio::test]
async fn upstream_429_includes_retry_after_message_and_header() {
    let base = spawn_mock().await;
    let app = app(AppState::new("rl-key", base, TOKEN));
    let req = Request::builder()
        .uri("/api/credits")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(resp.headers()[header::RETRY_AFTER], "3");
    let v = body_json(resp).await;
    let msg = v["error"].as_str().expect("error string");
    assert!(msg.contains("Rate limit exceeded"), "{msg}");
    assert!(msg.contains("retry after 3s"), "{msg}");
}

#[tokio::test]
async fn activity_without_management_key_returns_400() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/activity")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(resp).await, json!({"error": "no management key"}));
}

#[tokio::test]
async fn activity_with_management_key_returns_trimmed_rows() {
    let app = test_app_with_mgmt().await;
    let req = Request::builder()
        .uri("/api/activity")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!([
            {
                "date": "2026-12-28 00:00:00", "model": "deepseek/deepseek-v4.1-flash-1214",
                "provider_name": "deepseek", "requests": 30, "prompt_tokens": 2089905,
                "completion_tokens": 7115, "reasoning_tokens": 2765, "cached_tokens": 2023360,
                "usage": 0.009724, "byok_usage_inference": 0
            },
            {
                "date": "2026-12-27", "model": "m/two", "provider_name": "Provider Two",
                "requests": 1, "prompt_tokens": 7, "completion_tokens": 2,
                "reasoning_tokens": 0, "cached_tokens": 0, "usage": 0.002,
                "byok_usage_inference": null
            }
        ])
    );
}

#[tokio::test]
async fn generation_returns_trimmed_detail() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/generation?id=gen-abc")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!({
            "id": "gen-abc", "model": "m/one", "provider_name": "Provider One",
            "created_at": "2026-12-29T10:00:00Z", "latency": 1.2, "generation_time": 0.8,
            "finish_reason": "stop", "tokens_prompt": 10, "tokens_completion": 5,
            "tokens_reasoning": 2, "usage": 0.01, "streamed": true, "cancelled": false,
            "is_byok": false
        })
    );
}

#[tokio::test]
async fn generation_feedback_requires_management_key() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/generation/gen-abc/feedback")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"rating": "up"}).to_string()))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(resp).await, json!({"error": "no management key"}));
}

#[tokio::test]
async fn generation_feedback_posts_rating_with_management_key() {
    let app = test_app_with_mgmt().await;
    for rating in ["up", "down"] {
        let req = Request::builder()
            .method("POST")
            .uri("/api/generation/gen-abc/feedback")
            .header("x-access-token", TOKEN)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"rating": rating}).to_string()))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{rating}");
        assert_eq!(
            body_json(resp).await,
            json!({"data": {"success": true, "id": "gen-abc", "rating": rating}})
        );
    }
}

#[tokio::test]
async fn generation_feedback_rejects_invalid_rating() {
    let app = test_app_with_mgmt().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/generation/gen-abc/feedback")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"rating": "meh"}).to_string()))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(resp).await, json!({"error": "invalid rating"}));
}

#[tokio::test]
async fn presets_require_management_key_and_return_trimmed_list() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/presets")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(resp).await, json!({"error": "no management key"}));

    let app = test_app_with_mgmt().await;
    let req = Request::builder()
        .uri("/api/presets")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!([{
            "id": "p1", "name": "My Preset", "slug": "my-preset", "status": "active",
            "model": "m/one", "created_at": "2026-04-20T10:00:00Z",
            "updated_at": "2026-04-21T10:00:00Z"
        }])
    );
}

#[tokio::test]
async fn create_preset_validates_and_forwards_whitelisted_params() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/presets")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"name": "P", "model": "m/one"}).to_string()))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(resp).await, json!({"error": "no management key"}));

    let app = test_app_with_mgmt().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/presets")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"model": "m/one"}).to_string()))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        body_json(resp).await,
        json!({"error": "preset name and model are required"})
    );

    let req = Request::builder()
        .method("POST")
        .uri("/api/presets")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "name": "New Preset", "model": "m/one", "temperature": 0.4,
                "reasoning_effort": "HIGH", "unknown": "ignored"
            })
            .to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!({"data": {
            "id": "p-new", "name": "New Preset", "slug": "new-preset", "status": "active",
            "designated_version": {"config": {"model": "m/one", "temperature": 0.4}}
        }})
    );
}

#[tokio::test]
async fn keys_require_management_key_and_return_read_only_rows() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/keys")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(resp).await, json!({"error": "no management key"}));

    let app = test_app_with_mgmt().await;
    let req = Request::builder()
        .uri("/api/keys")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!([{
            "hash": "abc", "label": "Prod", "usage": 25.5, "limit": 100,
            "limit_remaining": 74.5, "disabled": false,
            "expires_at": "2027-12-31T23:59:59Z"
        }])
    );
}

#[tokio::test]
async fn static_routes_need_no_token() {
    let app = test_app().await;
    for (uri, needle) in [
        ("/", "<html"),
        ("/style.css", "prefers-color-scheme"),
        ("/app.js", "localStorage"),
        ("/lib.js", "MDLib"),
    ] {
        let req = Request::builder().uri(uri).body(Body::empty()).unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{uri}");
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains(needle), "{uri} missing {needle}");
    }
}

#[tokio::test]
async fn uitest_route_is_debug_only() {
    let app = test_app().await;
    let req = Request::builder().uri("/uitest.html").body(Body::empty()).unwrap();
    let resp = app.oneshot(req).await.unwrap();
    if cfg!(debug_assertions) {
        assert_eq!(resp.status(), StatusCode::OK);
    } else {
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }
}

#[tokio::test]
async fn security_headers_are_set_on_all_responses() {
    let app = test_app().await;
    for (uri, token) in [("/", false), ("/api/models", true), ("/api/models", false)] {
        let mut req = Request::builder().uri(uri);
        if token {
            req = req.header("x-access-token", TOKEN);
        }
        let resp = app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
        let h = resp.headers();
        assert_eq!(h[header::X_CONTENT_TYPE_OPTIONS], "nosniff", "{uri}");
        assert_eq!(h[header::X_FRAME_OPTIONS], "DENY", "{uri}");
        assert_eq!(h[header::REFERRER_POLICY], "no-referrer", "{uri}");
        let csp = h[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
        assert!(csp.contains("object-src 'none'"), "{csp}");
        assert!(csp.contains("base-uri 'none'"), "{csp}");
        assert!(csp.contains("frame-ancestors 'none'"), "{csp}");
        assert!(csp.contains("form-action 'self'"), "{csp}");
        assert!(csp.contains("img-src 'self' data: https:"), "{csp}");
        assert!(csp.contains("media-src 'self' data: https:"), "{csp}");
        assert_eq!(h[header::CACHE_CONTROL], "no-store", "{uri}");
    }
}

#[tokio::test]
async fn chat_json_parse_rejection_is_json_error() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{not json"))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert!(resp.headers()[header::CONTENT_TYPE].to_str().unwrap().starts_with("application/json"));
    let v = body_json(resp).await;
    assert!(v["error"].is_string(), "{v}");
}

#[tokio::test]
async fn chat_accepts_bodies_above_default_2mib_limit() {
    let app = test_app().await;
    let content = "a".repeat(3 * 1024 * 1024);
    let req = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"model": "m/one", "messages": [{"role": "user", "content": content}]})
                .to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    let status = resp.status();
    let body = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
}

#[tokio::test]
async fn chat_rejects_bodies_above_16mib_with_json_error() {
    let app = test_app().await;
    let content = "a".repeat(16 * 1024 * 1024);
    let req = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"model": "m/one", "messages": [{"role": "user", "content": content}]})
                .to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert!(resp.headers()[header::CONTENT_TYPE].to_str().unwrap().starts_with("application/json"));
    let v = body_json(resp).await;
    assert!(v["error"].is_string(), "{v}");
}

#[tokio::test]
async fn chat_non_json_upstream_error_is_wrapped_as_json() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"model": "text-error", "messages": [{"role": "user", "content": "hi"}]})
                .to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert!(resp.headers()[header::CONTENT_TYPE].to_str().unwrap().starts_with("application/json"));
    let v = body_json(resp).await;
    assert!(v["error"].as_str().unwrap().contains("upstream boom"), "{v}");
}

#[tokio::test]
async fn non_json_upstream_get_error_is_wrapped_as_json() {
    let base = spawn_mock().await;
    let app = app(AppState::new("text-key", base, TOKEN));
    let req = Request::builder()
        .uri("/api/credits")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert!(resp.headers()[header::CONTENT_TYPE].to_str().unwrap().starts_with("application/json"));
    let v = body_json(resp).await;
    assert!(v["error"].as_str().unwrap().contains("upstream exploded"), "{v}");
}

#[tokio::test]
async fn oversized_upstream_json_get_is_rejected() {
    let base = spawn_mock().await;
    let app = app(AppState::new("huge-key", base, TOKEN));
    let req = Request::builder()
        .uri("/api/credits")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
    let v = body_json(resp).await;
    assert!(v["error"].as_str().unwrap().contains("too large"), "{v}");
}


#[tokio::test]
async fn chat_forwards_provider_routing() {
    let app = test_app().await;
    let provider = json!({
        "sort": "price",
        "only": ["openai", "anthropic"],
        "allow_fallbacks": false,
        "data_collection": "deny",
        "zdr": true,
        "max_price": {"prompt": 2.0, "completion": 2.0}
    });
    let req = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "model": "check-provider",
                "messages": [{"role": "user", "content": "hi"}],
                "provider": provider
            })
            .to_string(),
        ))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(body_json(resp).await, json!({ "provider": provider }));

    let plain = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "model": "check-provider",
                "messages": [{"role": "user", "content": "hi"}]
            })
            .to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(plain).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(body_json(resp).await, json!({ "provider": null }));
}

#[tokio::test]
async fn transcribe_posts_audio_and_returns_text() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/transcribe")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"audio": "data:audio/webm;codecs=opus;base64,QUJD"}).to_string()))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let v = body_json(resp).await;
    assert_eq!(v["text"], json!("hello world"));
    assert_eq!(v["usage"]["total_tokens"], json!(5));
}

#[tokio::test]
async fn transcribe_rejects_invalid_audio_without_upstream() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/transcribe")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"audio": "not-a-data-url"}).to_string()))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(resp).await, json!({"error": "invalid audio data"}));
}

#[tokio::test]
async fn image_models_and_generate_image_are_trimmed() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/images/models")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!([{"id": "img/one", "name": "Img One", "description": "image model"}])
    );

    let req = Request::builder()
        .method("POST")
        .uri("/api/images")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"model": "img/one", "prompt": "  a cat  "}).to_string()))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!({"images": ["https://cdn.example/a.png", "data:image/png;base64,QUJD"]})
    );

    // Explicit empty references must not add input_references upstream.
    let req = Request::builder()
        .method("POST")
        .uri("/api/images")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"model": "img/one", "prompt": "a cat", "references": []}).to_string(),
        ))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // References are sanitized and forwarded as input_references.
    let req = Request::builder()
        .method("POST")
        .uri("/api/images")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "model": "img/ref",
                "prompt": "a cat",
                "references": [
                    " data:image/png;base64,QUJD ",
                    "data:image/png;base64,QUJD",
                    "https://cdn.example/src.png",
                    "   "
                ]
            })
            .to_string(),
        ))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!({"images": ["https://cdn.example/a.png", "data:image/png;base64,QUJD"]})
    );
}

#[tokio::test]
async fn generate_image_rejects_blank_prompt_and_non_json() {
    let app = test_app().await;
    for body in [json!({"model": "img/one", "prompt": "   "}), json!({"model": "", "prompt": "a cat"})] {
        let req = Request::builder()
            .method("POST")
            .uri("/api/images")
            .header("x-access-token", TOKEN)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(resp).await, json!({"error": "model and prompt are required"}));
    }
    let req = Request::builder()
        .method("POST")
        .uri("/api/images")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{not json"))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert!(body_json(resp).await["error"].is_string());
}

#[tokio::test]
async fn video_models_submit_and_status_are_trimmed() {
    let app = test_app().await;
    let req = Request::builder()
        .uri("/api/videos/models")
        .header("x-access-token", TOKEN)
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!([{"id": "vid/one", "name": "Vid One", "description": "video model"}])
    );

    let req = Request::builder()
        .method("POST")
        .uri("/api/videos")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"model": "vid/one", "prompt": "a clip"}).to_string()))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(body_json(resp).await, json!({"id": "vid_123", "status": "queued"}));

    let get_status = |id: &str| {
        let app = app.clone();
        let id = id.to_string();
        async move {
            let req = Request::builder()
                .uri(format!("/api/videos/{id}"))
                .header("x-access-token", TOKEN)
                .body(Body::empty())
                .unwrap();
            app.oneshot(req).await.unwrap()
        }
    };
    let resp = get_status("vid_123").await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(body_json(resp).await, json!({"status": "in_progress"}));

    let resp = get_status("vid_done").await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!({"status": "completed", "video_url": "https://cdn.example/v.mp4"})
    );

    let resp = get_status("vid_fail").await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(body_json(resp).await, json!({"status": "failed", "error": "bad prompt"}));

    let resp = get_status("bad%20id").await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(resp).await, json!({"error": "invalid video id"}));
}

#[tokio::test]
async fn speech_returns_base64_audio() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/speech")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"input": "say hi"}).to_string()))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        body_json(resp).await,
        json!({"audio_base64": "SUQz", "content_type": "audio/mpeg"})
    );
}

#[tokio::test]
async fn speech_rejects_empty_input() {
    let app = test_app().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/speech")
        .header("x-access-token", TOKEN)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"input": "   "}).to_string()))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
}
