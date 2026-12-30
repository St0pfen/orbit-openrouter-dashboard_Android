use axum::Router;
use std::time::Duration;

pub mod api;
pub mod http_error;
pub mod openrouter;

/// Total timeout for JSON API requests (models, key, credits, activity, generation).
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Handshake timeout for streaming chat requests; the body stream itself has no total timeout.
pub const STREAM_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone)]
pub struct AppState {
    /// Client for JSON GET/POST requests, bounded by [`REQUEST_TIMEOUT`].
    pub client: reqwest::Client,
    /// Client for SSE chat streams: connect timeout only, no total request timeout.
    pub stream_client: reqwest::Client,
    /// Client for video status polls: never follows redirects.
    pub poll_client: reqwest::Client,
    pub api_key: String,
    pub base_url: String,
    pub token: String,
    pub management_key: Option<String>,
}

impl AppState {
    pub fn new(api_key: impl Into<String>, base_url: impl Into<String>, token: impl Into<String>) -> Self {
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
            api_key: api_key.into(),
            base_url: base_url.into().trim_end_matches('/').to_string(),
            token: token.into(),
            management_key: None,
        }
    }

    /// Sets the separate OpenRouter management key used for GET /activity.
    pub fn with_management_key(mut self, key: impl Into<String>) -> Self {
        let key = key.into();
        let key = key.trim();
        self.management_key = if key.is_empty() { None } else { Some(key.to_string()) };
        self
    }
}

pub fn app(state: AppState) -> Router {
    api::router(state)
}
