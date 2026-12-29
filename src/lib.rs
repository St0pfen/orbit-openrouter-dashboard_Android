use axum::Router;
use std::time::Duration;

pub mod api;
pub mod openrouter;

#[derive(Clone)]
pub struct AppState {
    pub client: reqwest::Client,
    pub api_key: String,
    pub base_url: String,
    pub token: String,
    pub management_key: Option<String>,
}

impl AppState {
    pub fn new(api_key: impl Into<String>, base_url: impl Into<String>, token: impl Into<String>) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("http client");
        Self {
            client,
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
