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
        }
    }
}

pub fn app(state: AppState) -> Router {
    api::router(state)
}
